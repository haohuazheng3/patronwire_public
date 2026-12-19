/**
 * Feed polling shared by podcasts, newsletters and blogs: conditional GET (ETag / Last-Modified → 304), parse,
 * detect sponsors in items newer than the creator's watermark (first poll: 12 months of history, flagged backfill),
 * resolve shortener links within the run budget, store detections, schedule the next poll from the feed's cadence.
 *
 * Watermark discipline: when an item still has unresolved links (budget spent), processing stops before it, the
 * watermark stays behind it and the ETag is not stored, so the next poll sees it again after the backlog resolver
 * has run.
 *
 * Source switch: fail-closed — a source with no sources row counts as switched off (sourceEnabled).
 */
import { and, asc, eq, inArray, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { detect, type SponsorCandidate } from "./detect";
import { registrableDomain } from "./domains";
import { isBackfill } from "./events";
import { newestItemAt, parseFeed, type FeedItem, type ParsedFeed } from "./feed";
import type { Fetcher } from "./fetcher";
import { storeDetections, type ItemDetection } from "./pipeline";
import { resolveLinks, type ResolveBudget } from "./resolve";
import { bump, mapLimit, timeLeft, type StageContext } from "./runs";
import { audienceBand, type Platform } from "./taxonomy";
import { normaliseLine, sha1, slugify, templateLines, toBlocks } from "./text";

const DAY = 86_400_000;
const HOUR = 3_600_000;
export const BACKFILL_DAYS = 365;
const MAX_FIRST_POLL_ITEMS = 400;
/** Raw candidates below this cannot reach the feed threshold even with the known-brand bonuses (+20). */
const MIN_RAW_CONFIDENCE = 35;

export type CreatorRow = typeof schema.creators.$inferSelect;

export interface FeedPollOptions {
  platforms: Platform[];
  source: "podcast_rss" | "newsletter_rss";
  maxFeeds: number;
  concurrency?: number;
  resolveBudget: ResolveBudget;
}

/** Whether a source may run. Fail-closed: a key without a sources row is off (a missing seed never opens a source). */
export async function sourceEnabled(key: string): Promise<boolean> {
  const rows = await db().select({ enabled: schema.sources.enabled }).from(schema.sources).where(eq(schema.sources.key, key)).limit(1);
  return rows[0]?.enabled ?? false;
}

/** First occurrence of each item id (feeds list newest first; a repeated guid must not be stored twice). */
export function uniqueItems(items: FeedItem[]): FeedItem[] {
  const seen = new Set<string>();
  return items.filter((i) => {
    const k = i.id.slice(0, 200);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Public page cited for items without their own link: the creator's page, else the feed's channel link. */
export function itemSourceUrl(creatorUrl: string | null, feedLink: string | null): string | null {
  for (const u of [creatorUrl, feedLink]) if (u && /^https?:\/\//i.test(u.trim())) return u.trim();
  return null;
}

/** Next poll from the feed's publishing cadence: daily shows 2–6 h, weekly 12–24 h, slower feeds 48 h. */
export function nextPollDelay(items: FeedItem[], rankHint: number | null, foundNew: boolean): number {
  const dates = items
    .map((i) => i.publishedAt?.getTime())
    .filter((t): t is number => typeof t === "number")
    .sort((a, b) => b - a)
    .slice(0, 11);
  let gap = 7 * DAY;
  if (dates.length >= 3) {
    const gaps = dates.slice(0, -1).map((t, i) => t - dates[i + 1]).sort((a, b) => a - b);
    gap = gaps[Math.floor(gaps.length / 2)];
  }
  const big = rankHint !== null && rankHint <= 50;
  let delay: number;
  if (gap <= 1.5 * DAY) delay = big ? 2 * HOUR : foundNew ? 3 * HOUR : 6 * HOUR;
  else if (gap <= 8 * DAY) delay = big ? 12 * HOUR : 24 * HOUR;
  else delay = 48 * HOUR;
  // Dormant feeds (newest item older than 60 days): weekly.
  if (dates.length && Date.now() - dates[0] > 60 * DAY) delay = 7 * DAY;
  const jitter = 1 + (Math.random() * 0.2 - 0.1);
  return Math.round(delay * jitter);
}

export function failureDelay(failCount: number): number {
  return Math.min(7 * DAY, 2 ** Math.min(failCount, 8) * HOUR);
}

/** Lower-case tokens a vanity path / promo code would use for this creator. */
export function slugHints(c: Pick<CreatorRow, "title" | "slug" | "url" | "feedUrl" | "author">): string[] {
  const out = new Set<string>();
  const add = (s: string | null | undefined) => {
    const v = (s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
    if (v.length >= 3 && v.length <= 24) out.add(v);
  };
  add(c.slug.replace(/-/g, ""));
  const words = c.title.toLowerCase().replace(/^the\s+/, "").replace(/[’']/g, "").split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !["the", "and", "with", "show", "podcast", "newsletter", "daily", "weekly"].includes(w));
  if (words[0]) add(words[0]);
  if (words.length >= 2) add(words.slice(0, 2).join(""));
  add(words.join(""));
  for (const u of [c.url, c.feedUrl]) {
    const d = u ? registrableDomain(u) : null;
    if (d) add(d.split(".")[0]);
  }
  if (c.author) {
    const first = c.author.split(/[\s,&]+/)[0];
    if (first && first.length >= 3) add(first);
  }
  return [...out];
}

export function ownDomains(c: Pick<CreatorRow, "url" | "feedUrl">, feed?: ParsedFeed | null): string[] {
  const out = new Set<string>();
  for (const u of [c.url, c.feedUrl, feed?.link ?? null]) {
    const d = u ? registrableDomain(u) : null;
    if (d) out.add(d);
  }
  return [...out];
}

interface PollOutcome {
  newItems: number;
  detections: number;
  sponsorships: number;
  newSponsorships: number;
  events: number;
  pending: number;
  promoted: number;
}

/** Poll one feed end to end. Exported for the dry-run script and tests with a stubbed store. */
export async function pollFeed(c: CreatorRow, f: Fetcher, opts: Pick<FeedPollOptions, "source" | "resolveBudget">, stats: Record<string, number>): Promise<PollOutcome | null> {
  const now = new Date();
  const res = await f.fetch(c.feedUrl as string, {
    etag: c.etag,
    lastModified: c.lastModified,
    accept: "application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.8, */*;q=0.5",
    timeoutMs: 25_000,
  });
  if (res.error === "deadline") return null;
  if (res.notModified) {
    bump(stats, "notModified");
    const recentNew = c.lastItemAt && now.getTime() - c.lastItemAt.getTime() < 2 * DAY;
    const delay = recentNew ? (c.rankHint !== null && c.rankHint <= 50 ? 2 * HOUR : 4 * HOUR) : 12 * HOUR;
    await db().update(schema.creators).set({ lastPolledAt: now, nextPollAt: new Date(now.getTime() + delay), failCount: 0, lastError: null }).where(eq(schema.creators.id, c.id));
    return { newItems: 0, detections: 0, sponsorships: 0, newSponsorships: 0, events: 0, pending: 0, promoted: 0 };
  }
  const feed = res.ok && res.text ? parseFeed(res.text, { truncated: res.truncated }) : null;
  if (!feed) {
    bump(stats, res.robotsBlocked ? "robotsBlocked" : "errors");
    const failCount = c.failCount + 1;
    const gone = (res.status === 404 || res.status === 410) && failCount >= 8;
    await db()
      .update(schema.creators)
      .set({
        lastPolledAt: now,
        failCount,
        lastError: (res.robotsBlocked ? "robots.txt disallows" : res.error ?? `HTTP ${res.status}${res.ok ? " (unparseable feed)" : ""}`).slice(0, 300),
        nextPollAt: new Date(now.getTime() + (res.robotsBlocked ? 7 * DAY : failureDelay(failCount))),
        tracked: gone ? false : c.tracked,
      })
      .where(eq(schema.creators.id, c.id));
    return null;
  }
  bump(stats, "feeds");
  const firstPoll = c.lastPolledAt === null || c.lastItemAt === null;
  const cutoff = firstPoll ? now.getTime() - BACKFILL_DAYS * DAY : (c.lastItemAt as Date).getTime();
  let fresh = uniqueItems(feed.items).filter((i) => (i.publishedAt ? i.publishedAt.getTime() > cutoff : firstPoll));
  if (firstPoll) fresh = fresh.slice(0, MAX_FIRST_POLL_ITEMS);
  fresh.sort((a, b) => (a.publishedAt?.getTime() ?? 0) - (b.publishedAt?.getTime() ?? 0)); // oldest first

  const own = ownDomains(c, feed);
  const hints = slugHints(c);
  // Template lines: lines repeated in ≥5 of the feed's recent items (standing affiliate links, show boilerplate).
  const recent = feed.items.slice(0, 40);
  const tpl = recent.length >= 8 ? templateLines(recent.map((i) => toBlocks(i.body).map((b) => normaliseLine(b.text))), 5) : new Set<string>();
  const creatorCtx = { ownDomains: own, slugHints: hints, templateLines: tpl };
  const platform = c.platform as Platform;

  // Pass 1: detect; collect links that need one resolution.
  const first = fresh.map((item) => ({ item, r: detect({ platform, title: item.title, body: item.body, itemLink: item.link, creator: creatorCtx }) }));
  const toResolve = first.flatMap((x) => x.r.candidates.filter((cd) => cd.needsResolve && cd.rawUrl && cd.confidence >= MIN_RAW_CONFIDENCE).map((cd) => cd.rawUrl as string));
  const { resolved, pending } = toResolve.length ? await resolveLinks(toResolve, f, opts.resolveBudget) : { resolved: new Map<string, string>(), pending: [] as string[] };
  const pendingSet = new Set(pending);
  const sourceUrl = itemSourceUrl(c.url, feed.link);

  const dets: ItemDetection[] = [];
  let stopAt: number | null = null;
  let daiSeen = false;
  for (let i = 0; i < first.length; i++) {
    const { item } = first[i];
    let { r } = first[i];
    if (r.dai) daiSeen = true;
    const needs = r.candidates.filter((cd) => cd.needsResolve && cd.rawUrl);
    if (needs.some((cd) => pendingSet.has(cd.rawUrl as string))) {
      stopAt = i;
      break;
    }
    if (needs.length) r = detect({ platform, title: item.title, body: item.body, itemLink: item.link, creator: creatorCtx, resolved });
    const candidates: SponsorCandidate[] = r.candidates.filter((cd) => cd.confidence >= MIN_RAW_CONFIDENCE && !cd.needsResolve);
    if (!candidates.length) continue;
    dets.push({
      item: { externalId: item.id, title: item.title, url: item.link, sourceUrl, publishedAt: item.publishedAt, descHash: sha1(item.body).slice(0, 16) },
      candidates,
      backfill: isBackfill(item.publishedAt, now, c.createdAt, firstPoll),
    });
  }
  const processed = stopAt === null ? fresh : fresh.slice(0, stopAt);
  const stored = dets.length
    ? await storeDetections({ id: c.id, platform: c.platform, title: c.title, categories: c.categories, audienceBand: c.audienceBand, createdAt: c.createdAt, source: opts.source }, dets, f)
    : null;

  const complete = stopAt === null;
  const newest = newestItemAt(processed);
  const watermark = newest && (!c.lastItemAt || newest > c.lastItemAt) ? newest : c.lastItemAt ?? (complete ? newestItemAt(feed.items) : null);
  const delay = complete ? nextPollDelay(feed.items, c.rankHint, processed.length > 0) : HOUR;
  const set: Partial<CreatorRow> = {
    lastPolledAt: now,
    nextPollAt: new Date(now.getTime() + delay),
    failCount: 0,
    lastError: complete ? null : "links pending resolution",
    lastItemAt: watermark,
    updatedAt: now,
  };
  if (complete) {
    set.etag = res.etag;
    set.lastModified = res.lastModified;
  }
  if (daiSeen || (!c.dai && feed.items.slice(0, 5).some((it) => /megaphone\.fm\/adchoices|podcastchoices\.com\/adchoices|learn more about your ad choices/i.test(it.body)))) set.dai = true;
  if (feed.title && feed.title !== c.title && feed.title.length <= 200) set.title = feed.title;
  if (feed.imageUrl && feed.imageUrl !== c.imageUrl && /^https:\/\//.test(feed.imageUrl)) set.imageUrl = feed.imageUrl.slice(0, 1000);
  if (feed.link && !c.url && /^https?:\/\//.test(feed.link)) set.url = feed.link.slice(0, 1000);
  if (feed.author && !c.author) set.author = feed.author.slice(0, 200);
  if (feed.language && !c.language) set.language = feed.language.slice(0, 10);
  if (feed.newFeedUrl && /^https:\/\//.test(feed.newFeedUrl) && feed.newFeedUrl !== c.feedUrl) set.feedUrl = feed.newFeedUrl;
  await db().update(schema.creators).set(set).where(eq(schema.creators.id, c.id));
  return {
    newItems: processed.length,
    detections: dets.length,
    sponsorships: stored?.sponsorships ?? 0,
    newSponsorships: stored?.newSponsorships ?? 0,
    events: stored?.events ?? 0,
    pending: pending.length,
    promoted: stored?.promoted ?? 0,
  };
}

/** Poll every due feed of the given platforms until the stage deadline. */
export async function pollDueFeeds(ctx: StageContext, f: Fetcher, opts: FeedPollOptions): Promise<void> {
  if (!(await sourceEnabled(opts.source))) {
    ctx.stats.disabled = 1;
    return;
  }
  const now = new Date();
  const due = await db()
    .select()
    .from(schema.creators)
    .where(
      and(
        inArray(schema.creators.platform, opts.platforms),
        eq(schema.creators.tracked, true),
        eq(schema.creators.hidden, false),
        isNotNull(schema.creators.feedUrl),
        or(isNull(schema.creators.nextPollAt), lte(schema.creators.nextPollAt, now)),
      ),
    )
    .orderBy(sql`${schema.creators.nextPollAt} asc nulls first`, asc(schema.creators.id))
    .limit(opts.maxFeeds);
  ctx.stats.due = due.length;
  await mapLimit(
    due,
    opts.concurrency ?? 6,
    async (c) => {
      try {
        const out = await pollFeed(c, f, opts, ctx.stats);
        if (!out) return;
        bump(ctx.stats, "items", out.newItems);
        bump(ctx.stats, "itemsWithSponsors", out.detections);
        bump(ctx.stats, "sponsorships", out.sponsorships);
        bump(ctx.stats, "newSponsorships", out.newSponsorships);
        bump(ctx.stats, "events", out.events);
        bump(ctx.stats, "pendingLinks", out.pending);
        bump(ctx.stats, "brandsPromoted", out.promoted);
      } catch (e) {
        bump(ctx.stats, "errors");
        const msg = e instanceof Error ? e.message : String(e);
        await db()
          .update(schema.creators)
          .set({ failCount: c.failCount + 1, lastError: msg.slice(0, 300), nextPollAt: new Date(Date.now() + failureDelay(c.failCount + 1)) })
          .where(eq(schema.creators.id, c.id));
      }
    },
    () => timeLeft(ctx) < 25_000,
  );
}

/** Insert creators (seed / discovery) idempotently; returns how many were new. Slugs stay unique and stable. */
export async function upsertCreators(rows: { platform: Platform; externalId: string; title: string; url?: string | null; feedUrl: string; imageUrl?: string | null; author?: string | null; categories?: string[]; language?: string | null; country?: string | null; rankHint?: number | null; discoveredVia: string; audience?: number | null }[]): Promise<number> {
  if (!rows.length) return 0;
  const existingFeeds = await db()
    .select({ feedUrl: schema.creators.feedUrl, platform: schema.creators.platform, externalId: schema.creators.externalId, id: schema.creators.id, rankHint: schema.creators.rankHint })
    .from(schema.creators)
    .where(or(inArray(schema.creators.feedUrl, rows.map((r) => r.feedUrl)), inArray(schema.creators.externalId, rows.map((r) => r.externalId))));
  const known = new Set(existingFeeds.flatMap((e) => [e.feedUrl ?? "", `${e.platform}:${e.externalId}`]));
  // Refresh chart rank for shows we already track.
  for (const r of rows) {
    if (r.rankHint == null) continue;
    const e = existingFeeds.find((x) => x.feedUrl === r.feedUrl || (x.platform === r.platform && x.externalId === r.externalId));
    if (e && (e.rankHint === null || r.rankHint < e.rankHint)) await db().update(schema.creators).set({ rankHint: r.rankHint }).where(eq(schema.creators.id, e.id));
  }
  const fresh = rows.filter((r) => !known.has(r.feedUrl) && !known.has(`${r.platform}:${r.externalId}`));
  if (!fresh.length) return 0;
  const bases = fresh.map((r) => slugify(r.title) || slugify(registrableDomain(r.feedUrl) ?? "creator"));
  const taken = new Set(
    (await db().select({ slug: schema.creators.slug }).from(schema.creators).where(inArray(schema.creators.slug, bases.flatMap((b) => [b, `${b}-${fresh[0].platform}`])))).map((r) => r.slug),
  );
  const values = fresh.map((r, i) => {
    let slug = bases[i];
    if (taken.has(slug)) slug = `${slug}-${r.platform}`;
    if (taken.has(slug)) slug = `${bases[i]}-${sha1(r.externalId).slice(0, 6)}`;
    taken.add(slug);
    return {
      platform: r.platform,
      externalId: r.externalId,
      slug,
      title: r.title.slice(0, 200),
      url: r.url ?? null,
      feedUrl: r.feedUrl,
      imageUrl: r.imageUrl ?? null,
      author: r.author ?? null,
      categories: r.categories ?? [],
      language: r.language ?? null,
      country: r.country ?? null,
      rankHint: r.rankHint ?? null,
      audience: r.audience ?? null,
      // Only from a published count; without one the band stays "unknown" (no guessing from chart ranks).
      audienceBand: audienceBand(r.audience),
      discoveredVia: r.discoveredVia,
      nextPollAt: new Date(Date.now() + Math.floor(Math.random() * 6 * HOUR)),
    };
  });
  const res = await db().insert(schema.creators).values(values).onConflictDoNothing().returning({ id: schema.creators.id });
  return res.length;
}
