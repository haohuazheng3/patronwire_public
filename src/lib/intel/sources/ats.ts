/**
 * Hiring signals from public job-board APIs that exist for programmatic use: Greenhouse
 * (boards-api.greenhouse.io/v1/boards/{token}/jobs), Lever (api.lever.co/v0/postings/{token}?mode=json) and Ashby
 * (api.ashbyhq.com/posting-api/job-board/{token}). Weekly: for a slice of brands, try the board token derived from
 * the brand's domain / slug once per provider (cached in brand_boards; misses are re-probed after 60 days). Jobs
 * whose title matches creator / influencer / partnerships / affiliate / UGC marketing become brand_signals
 * (kind hiring) plus a hiring event; postings that disappear get expiresAt. LinkedIn is never touched.
 *
 * A board counts as the brand's only when its postings prove it (a posting URL on the brand's own domain) or, for
 * boards hosted on the provider's domain, when the token is exactly the brand's domain label; a board whose
 * postings live on another company's domain is not the brand's. Only a 404/410 is a miss: a timeout, 5xx, 429,
 * refusal or the stage deadline leaves the stored board untouched (and stops expiring that brand's postings).
 */
import { and, asc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { registrableDomain } from "../domains";
import { insertEvents, type EventInsert } from "../events";
import { sourceEnabled } from "../feedPoll";
import type { Fetcher } from "../fetcher";
import { bump, getState, mapLimit, setState, timeLeft, type StageContext } from "../runs";

const DAY = 86_400_000;
export type Provider = "greenhouse" | "lever" | "ashby";
const PROVIDERS: Provider[] = ["greenhouse", "lever", "ashby"];

/** Creator-facing roles only: a bare "Partnerships Lead" is usually B2B / public-sector and does not count. */
export const HIRING_TITLE = /\b(?:influencers?|creators?|ugc|affiliates?|ambassadors?|podcast\s+(?:partnerships?|sponsorships?|advertising)|social\s+(?:media\s+)?partnerships?|talent\s+partnerships?|brand\s+partnerships?|sponsorships?|youtube\s+(?:partnerships?|marketing)|community\s+(?:&|and)\s+creators?)\b/i;
const NOT_HIRING = /\b(?:content\s+creator\s+for\s+our\s+own|technical\s+partner|channel\s+partner|reseller|alliances?\s+engineer|solutions?\s+partner)\b/i;

export interface Job {
  id: string;
  title: string;
  url: string;
  publishedAt: Date | null;
  location: string | null;
  team: string | null;
}

export function boardUrl(provider: Provider, token: string): string {
  if (provider === "greenhouse") return `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(token)}/jobs`;
  if (provider === "lever") return `https://api.lever.co/v0/postings/${encodeURIComponent(token)}?mode=json`;
  return `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(token)}`;
}

export function parseJobs(provider: Provider, body: string): Job[] | null {
  try {
    const j = JSON.parse(body) as unknown;
    if (provider === "greenhouse") {
      const jobs = (j as { jobs?: { id: number; title: string; absolute_url: string; updated_at?: string; first_published?: string; location?: { name?: string } }[] }).jobs;
      if (!Array.isArray(jobs)) return null;
      return jobs.map((x) => ({ id: String(x.id), title: x.title, url: x.absolute_url, publishedAt: x.first_published ? new Date(x.first_published) : x.updated_at ? new Date(x.updated_at) : null, location: x.location?.name ?? null, team: null }));
    }
    if (provider === "lever") {
      if (!Array.isArray(j)) return null;
      return (j as { id: string; text: string; hostedUrl: string; createdAt?: number; categories?: { location?: string; team?: string } }[]).map((x) => ({ id: x.id, title: x.text, url: x.hostedUrl, publishedAt: x.createdAt ? new Date(x.createdAt) : null, location: x.categories?.location ?? null, team: x.categories?.team ?? null }));
    }
    const jobs = (j as { jobs?: { id: string; title: string; jobUrl: string; publishedAt?: string; location?: string; team?: string; department?: string; isListed?: boolean }[] }).jobs;
    if (!Array.isArray(jobs)) return null;
    return jobs.filter((x) => x.isListed !== false).map((x) => ({ id: x.id, title: x.title, url: x.jobUrl, publishedAt: x.publishedAt ? new Date(x.publishedAt) : null, location: x.location ?? null, team: x.team ?? x.department ?? null }));
  } catch {
    return null;
  }
}

export function isHiringForCreators(job: Pick<Job, "title" | "team">): boolean {
  return HIRING_TITLE.test(job.title) && !NOT_HIRING.test(job.title);
}

const PROVIDER_HOSTS: Record<Provider, string[]> = {
  greenhouse: ["greenhouse.io"],
  lever: ["lever.co"],
  ashby: ["ashbyhq.com"],
};

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * Whether a board found under a guessed token belongs to the brand: "verified" (a posting URL on the brand's
 * domain), "plausible" (postings hosted on the provider, token = the brand's domain label), or "foreign" (postings
 * on another company's domain, or a token that only matched the slug).
 */
export function boardOwnership(provider: Provider, token: string, jobs: Pick<Job, "url">[], brandDomain: string): "verified" | "plausible" | "foreign" {
  const brand = brandDomain.toLowerCase();
  let foreign = false;
  for (const j of jobs) {
    let host: string;
    try {
      host = new URL(j.url).hostname.toLowerCase();
    } catch {
      continue;
    }
    if (host === brand || host.endsWith(`.${brand}`)) return "verified";
    const reg = registrableDomain(host);
    // Postings on a domain that is neither the brand's nor the provider's: another company's board.
    if (reg && !PROVIDER_HOSTS[provider].includes(reg)) foreign = true;
  }
  if (foreign) return "foreign";
  return norm(token) === norm(brand.split(".")[0] ?? "") ? "plausible" : "foreign";
}

/** A definite "no board under this token" (anything else — 5xx, 429, timeout, refusal, deadline — is transient). */
export const isBoardMiss = (status: number): boolean => status === 404 || status === 410;

/** Board token guesses: the domain label and the slug without dashes ("wisprflow", "wispr-flow"). */
export function tokenFor(domain: string, slug: string): string[] {
  const label = domain.split(".")[0];
  return [...new Set([label, slug.replace(/-/g, ""), slug])].filter((t) => /^[a-z0-9-]{2,40}$/.test(t));
}

export async function syncAts(ctx: StageContext, f: Fetcher): Promise<void> {
  if (!(await sourceEnabled("ats"))) {
    ctx.stats.disabled = 1;
    return;
  }
  const cursor = (await getState<number>("intel:ats:cursor")) ?? 0;
  const brands = await db()
    .select({ id: schema.brands.id, name: schema.brands.name, domain: schema.brands.domain, slug: schema.brands.slug, categories: schema.brands.categories, parentId: schema.brands.parentId })
    .from(schema.brands)
    .where(and(gt(schema.brands.id, cursor), eq(schema.brands.hidden, false)))
    .orderBy(asc(schema.brands.id))
    .limit(60);
  if (!brands.length) {
    await setState("intel:ats:cursor", 0);
    return;
  }
  const boards = await db().select().from(schema.brandBoards).where(inArray(schema.brandBoards.brandId, brands.map((b) => b.id)));
  const boardKey = (id: number, p: string) => `${id}:${p}`;
  const known = new Map(boards.map((b) => [boardKey(b.brandId, b.provider), b]));
  const events: EventInsert[] = [];
  let last = cursor;
  await mapLimit(
    brands,
    4,
    async (b) => {
      last = Math.max(last, b.id);
      const live = new Set<string>();
      let anyBoard = false;
      // A known board we could not read this run: its postings are not in `live`, so nothing may be expired.
      let incomplete = false;
      for (const provider of PROVIDERS) {
        if (timeLeft(ctx) < 15_000) return;
        const k = known.get(boardKey(b.id, provider));
        if (k && !k.found && k.lastCheckedAt && Date.now() - k.lastCheckedAt.getTime() < 60 * DAY) continue;
        const tokens = k?.found ? [k.token] : tokenFor(b.domain, b.slug).slice(0, 2);
        let found: { token: string; jobs: Job[] } | null = null;
        let transient = false;
        for (const token of tokens) {
          const res = await f.fetch(boardUrl(provider, token), { accept: "application/json", timeoutMs: 15_000, retries: 1 });
          if (!res.ok) {
            if (!isBoardMiss(res.status)) transient = true;
            continue;
          }
          const jobs = parseJobs(provider, res.text);
          if (!jobs) {
            transient = true; // a 200 that is not the API's JSON proves nothing either way
            continue;
          }
          // Lever answers unknown tokens with []; only a non-empty list proves the board belongs to this company.
          if (jobs.length === 0 && provider === "lever") continue;
          if (boardOwnership(provider, token, jobs, b.domain) === "foreign") {
            bump(ctx.stats, "foreignBoards");
            continue;
          }
          found = { token, jobs };
          break;
        }
        if (!found && transient) {
          // Not a miss: keep the stored row as it is (found, token, lastCheckedAt) and retry on the next pass.
          bump(ctx.stats, "transient");
          if (k?.found) incomplete = true;
          continue;
        }
        await db()
          .insert(schema.brandBoards)
          .values({ brandId: b.id, provider, token: found?.token ?? tokens[0] ?? b.slug, found: !!found, lastCheckedAt: new Date() })
          .onConflictDoUpdate({ target: [schema.brandBoards.brandId, schema.brandBoards.provider], set: { token: sql`excluded.token`, found: sql`excluded.found`, lastCheckedAt: sql`excluded.last_checked_at` } });
        if (!found) continue;
        anyBoard = true;
        bump(ctx.stats, "boards");
        for (const job of found.jobs) {
          if (!isHiringForCreators(job) || !/^https:\/\//.test(job.url)) continue;
          live.add(job.url);
          const inserted = await db()
            .insert(schema.brandSignals)
            .values({ brandId: b.id, kind: "hiring", title: job.title.slice(0, 200), url: job.url.slice(0, 1000), detail: { provider, location: job.location, team: job.team }, observedAt: job.publishedAt ?? new Date() })
            .onConflictDoNothing()
            .returning({ id: schema.brandSignals.id, observedAt: schema.brandSignals.observedAt });
          if (inserted[0]) {
            bump(ctx.stats, "signals");
            events.push({
              kind: "hiring",
              dedupeKey: `hiring:${b.id}:${inserted[0].id}`,
              brandId: b.id,
              signalId: inserted[0].id,
              parentBrandId: b.parentId,
              categories: b.categories,
              confidence: 85,
              title: `${b.name} is hiring: ${job.title}`.slice(0, 200),
              detail: { url: job.url, provider },
              occurredAt: inserted[0].observedAt,
              backfill: !!job.publishedAt && Date.now() - job.publishedAt.getTime() > 14 * DAY,
            });
          }
        }
      }
      // Postings no longer listed on any board we read: expired (only when every known board was read).
      if (anyBoard && !incomplete) {
        const open = await db()
          .select({ id: schema.brandSignals.id, url: schema.brandSignals.url })
          .from(schema.brandSignals)
          .where(and(eq(schema.brandSignals.brandId, b.id), eq(schema.brandSignals.kind, "hiring"), isNull(schema.brandSignals.expiresAt)));
        const gone = open.filter((s) => !live.has(s.url)).map((s) => s.id);
        if (gone.length) {
          await db().update(schema.brandSignals).set({ expiresAt: new Date() }).where(inArray(schema.brandSignals.id, gone));
          bump(ctx.stats, "expired", gone.length);
        }
      }
    },
    () => timeLeft(ctx) < 20_000,
  );
  await setState("intel:ats:cursor", last);
  ctx.stats.events = await insertEvents(events);
}
