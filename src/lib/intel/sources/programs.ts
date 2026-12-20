/**
 * Brand-owned creator / affiliate / ambassador program pages.
 *  - Daily check: fetch each due page (robots-respecting), hash the normalised main text (nav/footer stripped);
 *    unchanged → next check in ~1 day. Changed → re-extract terms from the page itself (programExtract.ts), write a
 *    program_changes row with before/after and emit program_opened / program_closed / program_changed.
 *  - Weekly discovery: for brands without a program, mine the homepage's anchors for creator/affiliate/ambassador
 *    links and probe a short path dictionary against a soft-404 baseline. Confident pages (terms + status + apply
 *    link) are stored reviewState=auto; the rest wait as pending (not public, no alerts).
 * Never fetched: PartnerStack (code of conduct 4(b)), Impact (terms), LinkedIn — the shared list in
 * domains.ts:neverFetchReason, which the Fetcher also enforces on every redirect hop.
 */
import { and, asc, eq, gt, inArray, isNull, lte, notInArray, or, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { insertEvents, type EventInsert } from "../events";
import { neverFetchReason, registrableDomain } from "../domains";
import type { Fetcher } from "../fetcher";
import { contentHash, diffTerms, extractTerms, headlinePayout, looksLikeProgramPage, mainText, TERM_FIELDS, type ProgramTerms } from "../programExtract";
import { bump, getState, mapLimit, setState, timeLeft, type StageContext } from "../runs";
import { sha1, slugify } from "../text";
import { sourceEnabled } from "../feedPoll";
import { bigintArray } from "../sqlx";

const DAY = 86_400_000;
/** Pages are parsed (regexes, tokenizer) on at most this many characters. */
export const MAX_PAGE_CHARS = 512 * 1024;

export type ProgramRow = typeof schema.creatorPrograms.$inferSelect;

export function canFetchProgramUrl(url: string): boolean {
  return neverFetchReason(url) === null;
}

/** Integer columns (pay_min, pay_max, cap_per_post_usd, payout_usd) get whole dollars: "$12.50" → 13. */
export function wholeUsd(v: number | null | undefined): number | null {
  return v === null || v === undefined || !Number.isFinite(v) ? null : Math.round(v);
}

/** Terms as the row stores them (whole-dollar integer columns), for diffs against the stored row. */
export function storedTerms(t: ProgramTerms, cols: ReturnType<typeof termsToColumns> = termsToColumns(t)): ProgramTerms {
  return { ...t, payMin: cols.payMin, payMax: cols.payMax, capPerPostUsd: cols.capPerPostUsd };
}

export function termsToColumns(t: ProgramTerms) {
  return {
    payModel: t.payModel,
    payMin: wholeUsd(t.payMin),
    payMax: wholeUsd(t.payMax),
    commissionPct: t.commissionPct,
    commissionMonths: t.commissionMonths,
    cookieDays: t.cookieDays,
    cpmUsd: t.cpmUsd,
    cpaUsd: t.cpaUsd,
    capPerPostUsd: wholeUsd(t.capPerPostUsd),
    minAudience: t.minAudience,
    status: t.status === "unknown" ? undefined : t.status,
    applyUrl: t.applyUrl,
  };
}

function fieldSourcesFor(t: ProgramTerms, url: string, at: string, prev: ProgramRow["fieldSources"]): NonNullable<ProgramRow["fieldSources"]> {
  const out: NonNullable<ProgramRow["fieldSources"]> = { ...(prev ?? {}) };
  for (const f of TERM_FIELDS) {
    const v = (t as unknown as Record<string, unknown>)[f];
    if (v === null || v === undefined || v === "unknown") continue;
    out[f] = { url, at };
  }
  return out;
}

function programTitle(row: Pick<ProgramRow, "title">): string {
  return row.title;
}

/** Daily: re-check due program pages. */
export async function checkPrograms(ctx: StageContext, f: Fetcher): Promise<void> {
  if (!(await sourceEnabled("program_page"))) {
    ctx.stats.disabled = 1;
    return;
  }
  const now = new Date();
  const due = await db()
    .select()
    .from(schema.creatorPrograms)
    .where(
      and(
        eq(schema.creatorPrograms.hidden, false),
        inArray(schema.creatorPrograms.source, ["curated", "program_page"]),
        notInArray(schema.creatorPrograms.reviewState, ["rejected"]),
        or(isNull(schema.creatorPrograms.nextCheckAt), lte(schema.creatorPrograms.nextCheckAt, now)),
      ),
    )
    .orderBy(sql`${schema.creatorPrograms.nextCheckAt} asc nulls first`)
    .limit(200);
  ctx.stats.due = due.length;
  const brandIds = [...new Set(due.map((p) => p.brandId))];
  const brands = brandIds.length
    ? await db().select({ id: schema.brands.id, name: schema.brands.name, categories: schema.brands.categories, parentId: schema.brands.parentId }).from(schema.brands).where(inArray(schema.brands.id, brandIds))
    : [];
  const brandById = new Map(brands.map((b) => [b.id, b]));
  let eventsInserted = 0;
  const checkOne = async (p: ProgramRow) => {
      const events: EventInsert[] = [];
      if (!canFetchProgramUrl(p.url)) {
        await db().update(schema.creatorPrograms).set({ nextCheckAt: new Date(Date.now() + 30 * DAY) }).where(eq(schema.creatorPrograms.id, p.id));
        return;
      }
      const res = await f.fetch(p.url, { accept: "text/html", timeoutMs: 20_000, maxBytes: 3 * 1024 * 1024 });
      if (res.error === "deadline") return;
      const jitter = Math.round(Math.random() * 4 * 3_600_000);
      // A page that was read is due again before the next daily run, not after it: this stage runs once a day, so
      // "a day and a bit" would mean every other day. 18–20 hours keeps every healthy page on a daily check.
      const nextDaily = () => new Date(Date.now() + 20 * 3_600_000 - Math.round(jitter / 2));
      if (!res.ok || !res.text) {
        bump(ctx.stats, res.robotsBlocked ? "robotsBlocked" : "errors");
        const failCount = p.failCount + 1;
        await db()
          .update(schema.creatorPrograms)
          .set({ failCount, lastCheckedAt: now, nextCheckAt: new Date(Date.now() + Math.min(14, 2 ** failCount) * DAY + jitter), ...(res.status === 404 || res.status === 410 ? (failCount >= 3 ? { status: "closed" } : {}) : {}) })
          .where(eq(schema.creatorPrograms.id, p.id));
        if ((res.status === 404 || res.status === 410) && failCount === 3 && p.status === "open" && p.reviewState !== "pending") {
          const b = brandById.get(p.brandId);
          if (b) eventsInserted += await insertEvents([programEvent("program_closed", p, b, { reason: `page returns HTTP ${res.status}` })]);
        }
        return;
      }
      bump(ctx.stats, "checked");
      const page = res.text.slice(0, MAX_PAGE_CHARS);
      const { text } = mainText(page);
      const hash = contentHash(text);
      if (hash === p.contentHash) {
        await db().update(schema.creatorPrograms).set({ lastCheckedAt: now, failCount: 0, nextCheckAt: nextDaily() }).where(eq(schema.creatorPrograms.id, p.id));
        return;
      }
      const terms = extractTerms(page, res.finalUrl || p.url);
      const cols = termsToColumns(terms);
      // Compare in stored units: integer columns hold whole dollars, so a page that still says "$12.50" is not a
      // change from the stored 13 (and the change record shows what the row will hold).
      const asStored = storedTerms(terms, cols);
      const changed = p.contentHash ? diffTerms(p as unknown as Record<string, unknown>, asStored) : [];
      const set: Partial<ProgramRow> = { contentHash: hash, lastCheckedAt: now, failCount: 0, nextCheckAt: nextDaily() };
      // Only overwrite fields the page states now (a redesign that drops a figure does not erase it).
      for (const [k, v] of Object.entries(cols)) if (v !== null && v !== undefined && !(k === "payModel" && v === "unknown")) (set as Record<string, unknown>)[k] = v;
      if (terms.contactEmail && !p.contactEmail) set.contactEmail = terms.contactEmail;
      if (changed.length) {
        set.lastChangedAt = now;
        set.fieldSources = fieldSourcesFor(terms, p.url, now.toISOString(), p.fieldSources);
        const before = Object.fromEntries(changed.map((k) => [k, (p as unknown as Record<string, unknown>)[k] ?? null]));
        const after = Object.fromEntries(changed.map((k) => [k, (asStored as unknown as Record<string, unknown>)[k] ?? null]));
        await db().insert(schema.programChanges).values({ programId: p.id, before, after, fields: changed });
        bump(ctx.stats, "changed");
        const b = brandById.get(p.brandId);
        if (b && p.reviewState !== "pending") {
          if (changed.includes("status") && terms.status === "open" && p.status !== "open") events.push(programEvent("program_opened", p, b, { before, after }, terms));
          else if (changed.includes("status") && terms.status === "closed") events.push(programEvent("program_closed", p, b, { before, after }, terms));
          else events.push(programEvent("program_changed", p, b, { before, after, fields: changed }, terms));
        }
      }
      // Events first: if they fail, the content hash is not advanced and the change is seen again next run.
      eventsInserted += await insertEvents(events);
      await db().update(schema.creatorPrograms).set(set).where(eq(schema.creatorPrograms.id, p.id));
  };
  await mapLimit(
    due,
    6,
    async (p) => {
      try {
        await checkOne(p);
      } catch (e) {
        // One bad page never aborts the batch: count it and back off this program only.
        bump(ctx.stats, "failed");
        console.warn(`[programs] check ${p.id} failed: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300));
        await db()
          .update(schema.creatorPrograms)
          .set({ failCount: p.failCount + 1, lastCheckedAt: now, nextCheckAt: new Date(Date.now() + Math.min(14, 2 ** (p.failCount + 1)) * DAY) })
          .where(eq(schema.creatorPrograms.id, p.id))
          .catch(() => undefined);
      }
    },
    () => timeLeft(ctx) < 20_000,
  );
  ctx.stats.events = eventsInserted;
  if (brandIds.length) await refreshOpenProgramFlag(brandIds);
}

export function programEvent(kind: "program_opened" | "program_closed" | "program_changed" | "campaign_new" | "campaign_budget_low", p: Pick<ProgramRow, "id" | "brandId" | "title" | "payModel" | "categories" | "payMax" | "payMin" | "cpaUsd" | "capPerPostUsd">, b: { name: string; categories: string[]; parentId: number | null }, detail: Record<string, unknown>, terms?: Partial<ProgramTerms>, dedupeSuffix?: string): EventInsert {
  const now = new Date();
  const verb = { program_opened: "opened", program_closed: "closed", program_changed: "changed terms of", campaign_new: "launched", campaign_budget_low: "is running low on budget for" }[kind];
  return {
    kind,
    dedupeKey: `${kind}:${p.id}:${dedupeSuffix ?? sha1(JSON.stringify(detail)).slice(0, 12)}`,
    brandId: p.brandId,
    programId: p.id,
    parentBrandId: b.parentId,
    categories: [...new Set([...(b.categories ?? []), ...(p.categories ?? [])])],
    payModel: terms?.payModel ?? p.payModel,
    payoutUsd: wholeUsd(headlinePayout({ payMax: terms?.payMax ?? p.payMax, payMin: terms?.payMin ?? p.payMin, cpaUsd: terms?.cpaUsd ?? p.cpaUsd, capPerPostUsd: terms?.capPerPostUsd ?? p.capPerPostUsd })),
    confidence: 80,
    title: kind.startsWith("campaign") ? `${b.name} ${verb} a pay-per-view campaign` : `${b.name} ${verb} ${programTitle(p)}`,
    detail,
    occurredAt: now,
    backfill: false,
  };
}

/** brands.hasOpenProgram for the given brands (the rollup recomputes it too). */
export async function refreshOpenProgramFlag(brandIds: number[]): Promise<void> {
  if (!brandIds.length) return;
  await db().execute(sql`
    update brands b set has_open_program = exists (
      select 1 from creator_programs p where p.brand_id = b.id and p.status = 'open' and not p.hidden and p.review_state in ('auto','verified')
    ) where b.id = any(${bigintArray(brandIds)})`);
}

/* ------------------------------------------------------------------ discovery */

const PATHS = ["/creators", "/affiliates", "/affiliate", "/partners", "/ambassadors", "/creator-program", "/affiliate-program", "/influencers"];
const ANCHOR_RE = /\b(?:affiliates?|ambassadors?|creators?(?:\s+program)?|influencers?|partner\s+program|referral\s+program|become\s+a\s+partner)\b/i;
const HREF_RE = /(?:affiliat|ambassador|creator|influencer|partner-program|referral-program|\/partners?\b)/i;

export async function uniqueProgramSlug(base: string): Promise<string> {
  const b = slugify(base) || "program";
  const rows = await db().select({ slug: schema.creatorPrograms.slug }).from(schema.creatorPrograms).where(or(eq(schema.creatorPrograms.slug, b), sql`${schema.creatorPrograms.slug} like ${`${b}-%`}`));
  const taken = new Set(rows.map((r) => r.slug));
  if (!taken.has(b)) return b;
  for (let i = 2; i < 500; i++) if (!taken.has(`${b}-${i}`)) return `${b}-${i}`;
  return `${b}-${Date.now()}`;
}

/** Weekly: look for program pages on brands that have none yet (cursor over brand ids). */
export async function discoverPrograms(ctx: StageContext, f: Fetcher): Promise<void> {
  if (!(await sourceEnabled("program_page"))) {
    ctx.stats.disabled = 1;
    return;
  }
  const cursor = (await getState<number>("intel:progdisc:cursor")) ?? 0;
  const brands = await db()
    .select({ id: schema.brands.id, name: schema.brands.name, domain: schema.brands.domain, slug: schema.brands.slug, categories: schema.brands.categories, parentId: schema.brands.parentId })
    .from(schema.brands)
    .where(and(gt(schema.brands.id, cursor), eq(schema.brands.hidden, false), sql`not exists (select 1 from creator_programs p where p.brand_id = ${schema.brands.id})`))
    .orderBy(asc(schema.brands.id))
    .limit(40);
  if (!brands.length) {
    await setState("intel:progdisc:cursor", 0);
    return;
  }
  let eventsInserted = 0;
  let last = cursor;
  const discoverOne = async (b: (typeof brands)[number]) => {
      const events: EventInsert[] = [];
      const home = await f.fetch(`https://${b.domain}/`, { accept: "text/html", timeoutMs: 15_000, maxBytes: 2 * 1024 * 1024 });
      if (!home.ok || !home.text) return;
      bump(ctx.stats, "brands");
      const base = home.finalUrl || `https://${b.domain}/`;
      // Candidate URLs: anchors on the homepage (footer/nav are kept here on purpose), then the path dictionary.
      // Bounded quantifiers on a bounded page: no backtracking blow-up on malformed markup.
      const anchors = [...home.text.slice(0, MAX_PAGE_CHARS).matchAll(/<a\b[^>]{0,2000}?href\s*=\s*["']([^"'#]{1,2000})["'][^>]{0,2000}>([\s\S]{0,2000}?)<\/a>/gi)]
        .map((m) => ({ href: m[1], text: m[2].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() }))
        .filter((a) => (ANCHOR_RE.test(a.text) && a.text.length <= 40) || HREF_RE.test(a.href));
      const urls = new Set<string>();
      for (const a of anchors) {
        try {
          const u = new URL(a.href, base);
          if (!/^https?:$/.test(u.protocol) || !canFetchProgramUrl(u.toString())) continue;
          const d = registrableDomain(u.hostname);
          if (d !== b.domain && !/(?:dub\.co|partners\.dub\.co|rewardful\.com|firstpromoter\.com|tolt\.io)$/.test(u.hostname)) continue;
          if (/\/(?:blog|news|press|careers|jobs|legal|privacy|terms)\b/i.test(u.pathname)) continue;
          u.hash = "";
          urls.add(u.toString());
        } catch {
          /* skip */
        }
      }
      let baseline: { status: number; hash: string } | null = null;
      if (urls.size === 0) {
        const probe = await f.fetch(new URL(`/${sha1(b.domain).slice(0, 10)}-not-a-page`, base).toString(), { accept: "text/html", timeoutMs: 12_000, maxBytes: 1024 * 1024 });
        baseline = { status: probe.status, hash: probe.text ? contentHash(mainText(probe.text.slice(0, MAX_PAGE_CHARS)).text) : "" };
        for (const p of PATHS) urls.add(new URL(p, base).toString());
      }
      for (const url of [...urls].slice(0, 6)) {
        if (timeLeft(ctx) < 20_000) break;
        const r = await f.fetch(url, { accept: "text/html", timeoutMs: 15_000, maxBytes: 2 * 1024 * 1024 });
        if (!r.ok || !r.text) continue;
        const page = r.text.slice(0, MAX_PAGE_CHARS);
        const { text } = mainText(page);
        if (baseline && (contentHash(text) === baseline.hash || (baseline.status === 200 && r.finalUrl.replace(/\/$/, "") === base.replace(/\/$/, "")))) continue; // soft 404
        const terms = extractTerms(page, r.finalUrl || url);
        const verdict = looksLikeProgramPage(terms, text);
        if (!verdict.program) continue;
        const finalUrl = r.finalUrl || url;
        const slug = await uniqueProgramSlug(`${b.slug}-${terms.kind === "affiliate" ? "affiliate-program" : terms.kind === "ambassador" ? "ambassador-program" : "creator-program"}`);
        const at = new Date().toISOString();
        const cols = termsToColumns(terms);
        const inserted = await db()
          .insert(schema.creatorPrograms)
          .values({
            brandId: b.id,
            slug,
            title: `${b.name} ${terms.kind === "affiliate" ? "Affiliate Program" : terms.kind === "ambassador" ? "Ambassador Program" : "Creator Program"}`,
            url: finalUrl,
            applyUrl: terms.applyUrl,
            kind: terms.kind,
            platformHost: /dub\.co/.test(finalUrl) ? "dub" : "in_house",
            payModel: terms.payModel,
            payMin: cols.payMin,
            payMax: cols.payMax,
            commissionPct: cols.commissionPct,
            commissionMonths: cols.commissionMonths,
            cookieDays: cols.cookieDays,
            cpmUsd: cols.cpmUsd,
            cpaUsd: cols.cpaUsd,
            capPerPostUsd: cols.capPerPostUsd,
            minAudience: cols.minAudience,
            platforms: terms.platforms,
            categories: b.categories,
            contactEmail: terms.contactEmail,
            status: terms.status,
            reviewState: verdict.confident ? "auto" : "pending",
            source: "program_page",
            fieldSources: fieldSourcesFor(terms, finalUrl, at, null),
            confidence: verdict.confident ? 75 : 50,
            contentHash: contentHash(text),
            lastCheckedAt: new Date(),
            nextCheckAt: new Date(Date.now() + 20 * 3_600_000), // due at the next daily run
          })
          .onConflictDoNothing()
          .returning();
        if (inserted[0]) {
          bump(ctx.stats, verdict.confident ? "foundAuto" : "foundPending");
          if (verdict.confident && terms.status === "open") events.push(programEvent("program_opened", inserted[0], b, { discovered: true }, terms, "discovered"));
        }
        break; // one program per brand per run
      }
      eventsInserted += await insertEvents(events);
  };
  await mapLimit(
    brands,
    4,
    async (b) => {
      try {
        await discoverOne(b);
      } catch (e) {
        // A brand that throws is skipped (counted), never retried forever at the head of the cursor.
        bump(ctx.stats, "failed");
        console.warn(`[programs] discovery for brand ${b.id} failed: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300));
      }
      last = Math.max(last, b.id);
      await setState("intel:progdisc:cursor", last).catch(() => undefined);
    },
    () => timeLeft(ctx) < 25_000,
  );
  await setState("intel:progdisc:cursor", last);
  ctx.stats.events = eventsInserted;
  await refreshOpenProgramFlag(brands.map((b) => b.id));
}
