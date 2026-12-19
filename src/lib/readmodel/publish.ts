/**
 * Rebuilds the public read model (lib/readmodel/types.ts) from Neon and writes only changed objects to the store;
 * returns the public URLs that changed (for revalidateTag + IndexNow).
 *
 * Rules applied here (the public window):
 *  - Sponsorship rows: public grade (active, not hidden, confidence ≥ CONFIDENCE.public, source switched on,
 *    creator not hidden, brand not hidden, YouTube only with YT_DERIVED_PUBLIC=1) AND observedAt ≤ now − 7 days.
 *  - Brands: shown when they have at least one such row or a public program (review auto/verified, not hidden,
 *    source switched on). Fresh-only brands stay paid-only.
 *  - Aggregate counters may count fresh rows; they reveal no individual fact.
 *  - Sponsorship rows without a source URL are never public (publicGrade requires evidence_url).
 * Cost: profile pages are rebuilt only when a cheap per-brand / per-creator fingerprint (aggregates computed in
 * one SQL pass) differs from the manifest, plus a forced rebuild once a week on the daily run. Each object is
 * written only when its content hash changed. Global counters come from the per-brand aggregate and one
 * grouping-sets query instead of separate full-table counts; "latest rows" lists rank narrow columns first.
 * Every section (categories, new sponsors, stats, profiles, sitemap) is isolated: a failing section keeps its
 * previous snapshots and the run goes on.
 * Deletions: brand and creator pages that are no longer public (hidden, source switched off, below the public
 * grade) are deleted on every run — both sets are enumerated in full each time; other stale objects are deleted
 * on full runs that completed every section. Deletions count in `deleted` (the caller revalidates on them too).
 */
import { sql } from "drizzle-orm";
import { db, hasDatabase } from "@/lib/db";
import { ytDerivedPublic } from "@/lib/intel/events";
import { publicGrade } from "@/lib/intel/rollup";
import { CATEGORIES, CATEGORY_BY_SLUG, type AudienceBand, type EventKind, type Platform, type SponsorshipKind } from "@/lib/intel/taxonomy";
import { MIN_INDEXABLE_BRANDS } from "@/lib/public/categoryCopy";
import { sha1 } from "@/lib/intel/text";
import { deleteKey, getJson, putJson } from "./store";
import {
  PUBLIC_DELAY_DAYS,
  RM_PREFIX,
  rmKey,
  type BrandCard,
  type BrandIndex,
  type BrandProfile,
  type BrandRef,
  type CategorySnapshot,
  type CreatorProfile,
  type CreatorRef,
  type FeedSnapshot,
  type HomeSnapshot,
  type MonthCount,
  type NewSponsorsWeek,
  type ProgramCard,
  type ProgramIndex,
  type RmMeta,
  type SitemapIndex,
  type SponsorshipRow,
  type StatsSnapshot,
} from "./types";
import { bigintArray } from "@/lib/intel/sqlx";

export interface PublishResult {
  written: number;
  unchanged: number;
  /** Objects deleted this run (no longer public). */
  deleted: number;
  changedPaths: string[];
  /** Sections that failed (their previous snapshots were kept). */
  errors: string[];
}

const MANIFEST_KEY = `${RM_PREFIX}_manifest.json`;
const DAY = 86_400_000;
const FORCE_EVERY_MS = 7 * DAY;
const PLATFORM_CATS = ["podcast", "newsletter"] as const;

interface Manifest {
  v: 1;
  lastPublishedAt: string | null;
  forcedAt: string | null;
  /** key → content hash (meta excluded) */
  hashes: Record<string, string>;
  /** profile key → input fingerprint */
  fp: Record<string, string>;
}

/* ------------------------------------------------------------------ pure helpers (unit-tested) */

export function contentHashOf(value: Record<string, unknown>): string {
  const { meta: _meta, ...rest } = value;
  void _meta;
  return sha1(JSON.stringify(rest));
}

/** ISO week label "2026-w51". */
export function isoWeek(d: Date): string {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dow = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - dow);
  const y = t.getUTCFullYear();
  const week = Math.ceil(((t.getTime() - Date.UTC(y, 0, 1)) / DAY + 1) / 7);
  return `${y}-w${String(week).padStart(2, "0")}`;
}

/** Monday 00:00 UTC of the ISO week containing `d`. */
export function startOfIsoWeek(d: Date): Date {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() || 7) - 1));
  return t;
}

/**
 * Earliest first-sponsorship instant whose ISO week is rebuilt when rebuilding the last `weeks` weeks (the current
 * week included): aligned to a Monday, so the oldest rebuilt week is always complete — a partial week would
 * overwrite the full snapshot the daily run wrote.
 */
export function newSponsorsCutoff(now: Date, weeks: number): number {
  return startOfIsoWeek(now).getTime() - Math.max(0, weeks - 1) * 7 * DAY;
}

/** Keys to delete: not produced this run, within the prefixes this run fully enumerated. */
export function prunableKeys(keys: string[], produced: Set<string>, scope: { all: boolean; brands: boolean; creators: boolean }): string[] {
  return keys.filter(
    (k) =>
      !produced.has(k) &&
      (scope.all || (scope.brands && k.startsWith(`${RM_PREFIX}brand/`)) || (scope.creators && k.startsWith(`${RM_PREFIX}creator/`))),
  );
}

/** Sitemap category entries: only pages the routes index (≥ MIN_INDEXABLE_BRANDS brands), platform pages as paths. */
export function sitemapCategorySlugs(all: { slug: string; brands: number }[], platform: { platform: string; slug: string; brands: number }[]): string[] {
  return [
    ...all.filter((c) => c.brands >= MIN_INDEXABLE_BRANDS).map((c) => c.slug),
    ...platform.filter((c) => c.brands >= MIN_INDEXABLE_BRANDS && CATEGORY_BY_SLUG[c.slug]).map((c) => `${c.platform}-sponsors/${c.slug}`),
  ];
}

/** A brand card with its counters scoped to one platform (platform category pages rank and show these). */
export function platformCard(c: BrandCard, platform: Platform, counts: { s30: number; s90: number; total: number; c90: number } | undefined): BrandCard {
  return { ...c, sponsorships30d: counts?.s30 ?? 0, sponsorships90d: counts?.s90 ?? 0, sponsorshipsAll: counts?.total ?? 0, creators90d: counts?.c90 ?? 0, countsScope: platform };
}

/** Last 12 calendar months ending with the month of `now`, oldest first, zero-filled. */
export function monthSeries(counts: Map<string, number>, now: Date): MonthCount[] {
  const out: MonthCount[] = [];
  for (let i = 11; i >= 0; i--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    const m = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
    out.push({ month: m, count: counts.get(m) ?? 0 });
  }
  return out;
}

/** Page indexability rule: ≥3 public sponsorships in the last 12 months, or an open program. */
export function isIndexable(publicLast12m: number, hasOpenProgram: boolean): boolean {
  return publicLast12m >= 3 || hasOpenProgram;
}

/** Public URL paths for changed keys (creator pages are noindex and never pinged). */
export function pathForKey(key: string, indexableBrands: Set<string>): string | null {
  const k = key.slice(RM_PREFIX.length).replace(/\.json$/, "");
  if (k === "home") return "/";
  if (k === "brands") return "/brands";
  if (k === "feed") return "/feed";
  if (k === "programs") return "/programs";
  if (k === "stats") return "/stats";
  if (k === "sitemap") return null;
  if (k.startsWith("brand/")) {
    const slug = k.slice(6);
    return indexableBrands.has(slug) ? `/brands/${slug}` : null;
  }
  if (k.startsWith("category/")) return `/sponsors/${k.slice(9)}`;
  if (k.startsWith("new-sponsors/")) return `/new-sponsors/${k.slice(13)}`;
  const pc = /^(podcast|newsletter)-sponsors\/(.+)$/.exec(k);
  if (pc) return CATEGORY_BY_SLUG[pc[2]] ? `/${pc[1]}-sponsors/${pc[2]}` : null;
  return null;
}

/* ------------------------------------------------------------------ SQL row shapes */

type Num = number | string;
const n = (v: Num | null | undefined): number => (v === null || v === undefined ? 0 : Number(v));
const iso = (v: string | Date | null | undefined): string | null => (v ? new Date(v).toISOString() : null);

interface BrandRow {
  id: Num;
  slug: string;
  name: string;
  domain: string;
  website: string | null;
  logo_url: string | null;
  description: string | null;
  partner_url: string | null;
  contact_email: string | null;
  categories: string[] | null;
  parent_id: Num | null;
  first_seen_at: string | Date;
  last_seen_at: string | Date | null;
  sponsorships_30d: number;
  sponsorships_90d: number;
  sponsorships_all: number;
  creators_90d: number;
  platforms: string[] | null;
  small_creator_friendly: boolean;
  has_open_program: boolean;
  momentum: string;
  updated_at: string | Date;
}

interface BrandAgg {
  brand_id: Num;
  pub: Num;
  fresh: Num;
  d30: Num;
  first_any: string | Date | null;
  pub12: Num;
  first_pub: string | Date | null;
  last_pub: string | Date | null;
  promo: Num;
  max_id: Num | null;
}

interface SpRow {
  id: Num;
  brand_id: Num;
  creator_id: Num;
  kind: string;
  confidence: number;
  signals: string[] | null;
  evidence: string | null;
  evidence_url: string | null;
  promo_code: string | null;
  observed_at: string | Date;
  detected_at: string | Date;
  platform: string;
  content_title: string;
  content_url: string | null;
}

interface CreatorRow {
  id: Num;
  slug: string;
  title: string;
  platform: string;
  audience_band: string | null;
  image_url: string | null;
  url: string | null;
  author: string | null;
  categories: string[] | null;
  language: string | null;
  sponsorships_all: number;
  updated_at: string | Date;
}

interface ProgramRow {
  id: Num;
  brand_id: Num;
  slug: string;
  title: string;
  url: string;
  apply_url: string | null;
  kind: string;
  platform_host: string;
  pay_model: string;
  pay_min: number | null;
  pay_max: number | null;
  commission_pct: number | null;
  commission_months: number | null;
  cookie_days: number | null;
  cpm_usd: number | null;
  cpa_usd: number | null;
  cap_per_post_usd: number | null;
  budget_total_usd: number | null;
  budget_remaining_usd: number | null;
  min_audience: number | null;
  platforms: string[] | null;
  categories: string[] | null;
  summary: string | null;
  requirements: string | null;
  status: string;
  review_state: string;
  source: string;
  field_sources: Record<string, { url: string; at: string; conflict?: boolean }> | null;
  first_seen_at: string | Date;
  last_checked_at: string | Date | null;
  last_changed_at: string | Date | null;
}

async function q<T>(query: ReturnType<typeof sql>): Promise<T[]> {
  const res = await db().execute(query);
  return ((res as unknown as { rows?: T[] }).rows ?? []) as T[];
}

/* ------------------------------------------------------------------ publisher */

export async function publishReadModel(opts: { deadline: number; full?: boolean }): Promise<PublishResult> {
  const result: PublishResult = { written: 0, unchanged: 0, deleted: 0, changedPaths: [], errors: [] };
  if (!hasDatabase()) return result;
  const now = new Date();
  const publicBefore = new Date(now.getTime() - PUBLIC_DELAY_DAYS * DAY);
  const meta: RmMeta = { generatedAt: now.toISOString(), publicBefore: publicBefore.toISOString() };
  const manifest: Manifest = { v: 1, lastPublishedAt: null, forcedAt: null, hashes: {}, fp: {}, ...((await getJson<Manifest>(MANIFEST_KEY, { noCache: true })) ?? {}) };
  const force = !!opts.full && (!manifest.forcedAt || now.getTime() - Date.parse(manifest.forcedAt) > FORCE_EVERY_MS);
  const yt = ytDerivedPublic();
  const PG = publicGrade();
  const pb = publicBefore;
  const written = new Set<string>(); // keys produced this run (written or unchanged)
  const indexableBrands = new Set<string>();
  const changedKeys: string[] = [];

  const emit = async (key: string, value: Record<string, unknown>): Promise<void> => {
    written.add(key);
    const h = contentHashOf(value);
    if (manifest.hashes[key] === h) {
      result.unchanged++;
      return;
    }
    await putJson(key, value);
    manifest.hashes[key] = h;
    result.written++;
    changedKeys.push(key);
  };
  const timeUp = () => Date.now() > opts.deadline;
  /** Run one section; on failure keep its previous snapshots (nothing it would have produced is pruned). */
  const section = async (name: string, fn: () => Promise<void>): Promise<boolean> => {
    try {
      await fn();
      return true;
    } catch (e) {
      result.errors.push(name);
      console.error(`[publish] section ${name} failed: ${e instanceof Error ? e.message : String(e)}`.slice(0, 500));
      return false;
    }
  };

  /* ---------- base data */
  // Fail closed: a source is on only when its row exists and says enabled (a missing row is a disabled source).
  const enabledSources = new Set((await q<{ key: string }>(sql`select key from sources where enabled`)).map((r) => r.key));
  const brandRows = await q<BrandRow>(sql`
    select id, slug, name, domain, website, logo_url, description, partner_url, contact_email, categories, parent_id, first_seen_at, last_seen_at,
      sponsorships_30d, sponsorships_90d, sponsorships_all, creators_90d, platforms, small_creator_friendly, has_open_program, momentum, updated_at
    from brands where not hidden`);
  const brandById = new Map(brandRows.map((b) => [n(b.id), b]));
  const aggs = await q<BrandAgg>(sql`
    select s.brand_id,
      count(*) filter (where s.observed_at <= ${pb}) as pub,
      count(*) filter (where s.observed_at > ${pb}) as fresh,
      count(*) filter (where s.observed_at > now() - interval '30 days') as d30,
      min(s.observed_at) as first_any,
      count(*) filter (where s.observed_at <= ${pb} and s.observed_at > now() - interval '365 days') as pub12,
      min(s.observed_at) filter (where s.observed_at <= ${pb}) as first_pub,
      max(s.observed_at) filter (where s.observed_at <= ${pb}) as last_pub,
      count(distinct s.promo_code) filter (where s.observed_at <= ${pb} and s.promo_code is not null) as promo,
      max(s.id) filter (where s.observed_at <= ${pb}) as max_id
    from sponsorships s join creators c on c.id = s.creator_id
    where ${PG}
    group by s.brand_id`);
  const aggByBrand = new Map(aggs.map((a) => [n(a.brand_id), a]));
  const programRows = await q<ProgramRow>(sql`
    select p.* from creator_programs p join brands b on b.id = p.brand_id
    where not p.hidden and not b.hidden and p.review_state in ('auto', 'verified')
    order by case p.status when 'open' then 0 when 'waitlist' then 1 when 'invite_only' then 2 when 'unknown' then 3 else 4 end,
      coalesce(p.last_changed_at, p.first_seen_at) desc`);
  const progs = programRows.filter((p) => enabledSources.has(p.source));
  const signalCounts = new Map(
    (await q<{ brand_id: Num; c: Num }>(sql`select brand_id, count(*) as c from brand_signals where expires_at is null or expires_at > now() group by brand_id`)).map((r) => [n(r.brand_id), n(r.c)]),
  );

  /* ---------- public brand set + cards */
  const progsByBrand = new Map<number, ProgramRow[]>();
  for (const p of progs) progsByBrand.set(n(p.brand_id), [...(progsByBrand.get(n(p.brand_id)) ?? []), p]);
  const publicBrandIds = brandRows.map((b) => n(b.id)).filter((id) => n(aggByBrand.get(id)?.pub) > 0 || (progsByBrand.get(id)?.length ?? 0) > 0);
  const publicBrandSet = new Set(publicBrandIds);

  const ref = (b: BrandRow): BrandRef => ({ slug: b.slug, name: b.name, domain: b.domain });
  const cardCache = new Map<number, BrandCard>();
  const card = (id: number): BrandCard => {
    const hit = cardCache.get(id);
    if (hit) return hit;
    const b = brandById.get(id) as BrandRow;
    const a = aggByBrand.get(id);
    const ps = progsByBrand.get(id) ?? [];
    const progFirst = ps.map((p) => new Date(p.first_seen_at).getTime());
    const progLast = ps.map((p) => new Date(p.last_changed_at ?? p.first_seen_at).getTime());
    const firstCandidates = [a?.first_pub ? new Date(a.first_pub).getTime() : null, ...progFirst].filter((x): x is number => x !== null);
    const lastCandidates = [a?.last_pub ? new Date(a.last_pub).getTime() : null, ...progLast].filter((x): x is number => x !== null);
    const c: BrandCard = {
      ...ref(b),
      logoUrl: b.logo_url,
      categories: b.categories ?? [],
      momentum: (["active", "cooling", "dormant", "new"].includes(b.momentum) ? b.momentum : "dormant") as BrandCard["momentum"],
      sponsorships30d: b.sponsorships_30d,
      sponsorships90d: b.sponsorships_90d,
      sponsorshipsAll: b.sponsorships_all,
      creators90d: b.creators_90d,
      platforms: (b.platforms ?? []) as Platform[],
      smallCreatorFriendly: b.small_creator_friendly,
      hasOpenProgram: ps.some((p) => p.status === "open"),
      firstSeenAt: new Date(firstCandidates.length ? Math.min(...firstCandidates) : new Date(b.first_seen_at).getTime()).toISOString(),
      // Only public facts move this date (never a row still inside the delay window).
      lastSeenAt: lastCandidates.length ? new Date(Math.max(...lastCandidates)).toISOString() : null,
    };
    cardCache.set(id, c);
    return c;
  };
  const programCard = (p: ProgramRow): ProgramCard => {
    const b = brandById.get(n(p.brand_id)) as BrandRow;
    return {
      slug: p.slug,
      brand: ref(b),
      title: p.title,
      url: p.url,
      applyUrl: p.apply_url,
      kind: p.kind as ProgramCard["kind"],
      platformHost: p.platform_host,
      payModel: p.pay_model as ProgramCard["payModel"],
      payMin: p.pay_min,
      payMax: p.pay_max,
      commissionPct: p.commission_pct,
      commissionMonths: p.commission_months,
      cookieDays: p.cookie_days,
      cpmUsd: p.cpm_usd,
      cpaUsd: p.cpa_usd,
      capPerPostUsd: p.cap_per_post_usd,
      budgetTotalUsd: p.budget_total_usd,
      budgetRemainingUsd: p.budget_remaining_usd,
      minAudience: p.min_audience,
      platforms: (p.platforms ?? []) as Platform[],
      categories: p.categories?.length ? p.categories : b.categories ?? [],
      summary: p.summary,
      requirements: p.requirements,
      status: p.status as ProgramCard["status"],
      reviewState: p.review_state as ProgramCard["reviewState"],
      fieldSources: p.field_sources,
      firstSeenAt: new Date(p.first_seen_at).toISOString(),
      lastCheckedAt: iso(p.last_checked_at),
      lastChangedAt: iso(p.last_changed_at),
    };
  };
  const allProgramCards = progs.map(programCard);
  const openPrograms = allProgramCards.filter((p) => p.status === "open");
  for (const id of publicBrandIds) {
    const b = brandById.get(id) as BrandRow;
    if (isIndexable(n(aggByBrand.get(id)?.pub12), card(id).hasOpenProgram)) indexableBrands.add(b.slug);
  }

  /* ---------- creators + row materialisation */
  const creatorCache = new Map<number, CreatorRow>();
  const loadCreators = async (ids: number[]) => {
    const missing = [...new Set(ids)].filter((id) => !creatorCache.has(id));
    for (let i = 0; i < missing.length; i += 2000) {
      const chunk = missing.slice(i, i + 2000);
      const rows = await q<CreatorRow>(sql`
        select id, slug, title, platform, audience_band, image_url, url, author, categories, language, sponsorships_all, updated_at
        from creators where id = any(${bigintArray(chunk)})`);
      for (const r of rows) creatorCache.set(n(r.id), r);
    }
  };
  const creatorRef = (c: CreatorRow): CreatorRef => ({ slug: c.slug, title: c.title, platform: c.platform as Platform, audienceBand: (c.audience_band ?? "unknown") as AudienceBand, imageUrl: c.image_url });
  const toRow = (r: SpRow): SponsorshipRow | null => {
    const b = brandById.get(n(r.brand_id));
    const c = creatorCache.get(n(r.creator_id));
    if (!b || !c) return null;
    return {
      id: n(r.id),
      brand: ref(b),
      creator: creatorRef(c),
      kind: r.kind as SponsorshipKind,
      confidence: r.confidence,
      signals: r.signals ?? [],
      evidence: r.evidence ? r.evidence.slice(0, 280) : null,
      evidenceUrl: r.evidence_url,
      contentTitle: r.content_title,
      contentUrl: r.content_url,
      promoCode: r.promo_code,
      observedAt: new Date(r.observed_at).toISOString(),
      detectedAt: new Date(r.detected_at).toISOString(),
    };
  };
  const rowsOut = async (rows: SpRow[]): Promise<SponsorshipRow[]> => {
    await loadCreators(rows.map((r) => n(r.creator_id)));
    return rows.map(toRow).filter((x): x is SponsorshipRow => !!x);
  };
  const SP_COLS = sql`s.id, s.brand_id, s.creator_id, s.kind, s.confidence, s.signals, s.evidence, s.evidence_url, s.promo_code, s.observed_at, s.detected_at, s.platform, ci.title as content_title, ci.url as content_url`;
  const PUBLIC_FROM = sql`from sponsorships s join creators c on c.id = s.creator_id join brands b on b.id = s.brand_id join content_items ci on ci.id = s.content_item_id
    where ${PG} and not b.hidden and s.observed_at <= ${pb}`;

  /* ---------- global aggregates (from the per-brand aggregate: no extra full-table count) */
  let total = 0;
  let d30 = 0;
  let newb30 = 0;
  let freshTotal = 0;
  const since30 = now.getTime() - 30 * DAY;
  for (const a of aggs) {
    if (!brandById.has(n(a.brand_id))) continue; // hidden brands
    total += n(a.pub) + n(a.fresh);
    d30 += n(a.d30);
    freshTotal += n(a.fresh);
    if (a.first_any && new Date(a.first_any).getTime() > since30) newb30++;
  }
  const creatorsTracked = n((await q<{ c: Num }>(sql`select count(*) as c from creators where tracked and not hidden and (platform <> 'youtube' or ${yt})`))[0]?.c);
  const homeStats: HomeSnapshot["stats"] = {
    brandsTracked: publicBrandIds.length,
    creatorsTracked,
    sponsorshipsTracked: total,
    sponsorships30d: d30,
    programsOpen: openPrograms.length,
    newBrands30d: newb30,
  };

  // Brand × platform counters (platform category pages) plus per-platform and per-source totals (stats), in one
  // grouping-sets pass.
  type PlatCounts = { s30: number; s90: number; total: number; c90: number };
  const brandPlatMap = new Map<string, PlatCounts>();
  const byPlatform: Partial<Record<Platform, number>> = {};
  const bySourceCount = new Map<string, number>();
  for (const r of await q<{ brand_id: Num | null; platform: string | null; source: string | null; total: Num; s30: Num; s90: Num; c90: Num; g_brand: Num; g_plat: Num; g_src: Num }>(sql`
    select s.brand_id, s.platform, s.source, count(*) as total,
      count(*) filter (where s.observed_at > now() - interval '30 days') as s30,
      count(*) filter (where s.observed_at > now() - interval '90 days') as s90,
      count(distinct s.creator_id) filter (where s.observed_at > now() - interval '90 days') as c90,
      grouping(s.brand_id) as g_brand, grouping(s.platform) as g_plat, grouping(s.source) as g_src
    from sponsorships s join creators c on c.id = s.creator_id
    where ${PG}
    group by grouping sets ((s.brand_id, s.platform), (s.platform), (s.source))`)) {
    if (n(r.g_brand) === 0 && n(r.g_plat) === 0) brandPlatMap.set(`${n(r.brand_id)}:${r.platform}`, { s30: n(r.s30), s90: n(r.s90), total: n(r.total), c90: n(r.c90) });
    else if (n(r.g_plat) === 0 && r.platform) byPlatform[r.platform as Platform] = n(r.total);
    else if (n(r.g_src) === 0 && r.source) bySourceCount.set(r.source, n(r.total));
  }

  const publicCards = publicBrandIds.map(card);
  const byS90 = (a: BrandCard, b: BrandCard) => b.sponsorships90d - a.sponsorships90d || b.sponsorshipsAll - a.sponsorshipsAll || a.name.localeCompare(b.name);
  const firstPubOf = (id: number) => {
    const a = aggByBrand.get(id);
    return a?.first_pub ? new Date(a.first_pub).getTime() : null;
  };
  const brandIdBySlug = new Map(brandRows.map((b) => [b.slug, n(b.id)]));
  const newBrandsSince = (sinceMs: number, list: BrandCard[]) =>
    list
      .map((c) => ({ c, f: firstPubOf(brandIdBySlug.get(c.slug) as number) }))
      .filter((x): x is { c: BrandCard; f: number } => x.f !== null && x.f >= sinceMs)
      .sort((a, b) => b.f - a.f)
      .map((x) => x.c);

  /* ---------- home, brands index, feed, programs */
  const catSummary = CATEGORIES.map((cat) => {
    const list = publicCards.filter((c) => c.categories.includes(cat.slug));
    return { slug: cat.slug, brands: list.length, sponsorships90d: list.reduce((s, c) => s + c.sponsorships90d, 0) };
  });
  const homeOk = await section("home", async () => {
    const feedRows = await rowsOut(await q<SpRow>(sql`select ${SP_COLS} ${PUBLIC_FROM} order by s.observed_at desc, s.id desc limit 200`));
    const events30d: Partial<Record<EventKind, number>> = {};
    for (const r of await q<{ kind: string; c: Num }>(sql`
      select kind, count(*) as c from intel_events
      where occurred_at > now() - interval '30 days' and not backfill and (platform is null or platform <> 'youtube' or ${yt})
      group by kind`))
      events30d[r.kind as EventKind] = n(r.c);
    const home: HomeSnapshot = {
      meta,
      stats: homeStats,
      recent: feedRows.slice(0, 12),
      trending: publicCards.filter((c) => c.sponsorships30d > 0).sort((a, b) => b.sponsorships30d - a.sponsorships30d || b.creators90d - a.creators90d).slice(0, 10),
      newBrands: newBrandsSince(now.getTime() - 60 * DAY, publicCards).slice(0, 8),
      programs: openPrograms.slice(0, 6),
      categories: catSummary,
      events30d,
    };
    await emit(rmKey.home(), home as unknown as Record<string, unknown>);
    await emit(rmKey.brands(), { meta, brands: [...publicCards].sort(byS90) } satisfies BrandIndex as unknown as Record<string, unknown>);
    await emit(rmKey.feed(), { meta, items: feedRows, freshCount: freshTotal } satisfies FeedSnapshot as unknown as Record<string, unknown>);
    await emit(rmKey.programs(), { meta, programs: allProgramCards } satisfies ProgramIndex as unknown as Record<string, unknown>);
  });

  /* ---------- categories + platform categories */
  const platformCatStats: { platform: Platform; slug: string; brands: number }[] = [];
  const catsOk = await section("categories", async () => {
    // Latest rows per category and per category × platform: rank narrow columns first, then load the wide columns
    // (evidence, titles) only for the ≤20 picked per list.
    const catRecent = await q<SpRow & { cat: string; rn_cat: Num; rn_cp: Num }>(sql`
      with r as (
        select s.id, s.platform, s.observed_at, b.categories as bcats
        from sponsorships s join creators c on c.id = s.creator_id join brands b on b.id = s.brand_id
        where ${PG} and not b.hidden and s.observed_at <= ${pb} and s.observed_at > now() - interval '365 days'
      ),
      x as (
        select r.id, r.platform, cat,
          row_number() over (partition by cat order by r.observed_at desc, r.id desc) as rn_cat,
          row_number() over (partition by cat, r.platform order by r.observed_at desc, r.id desc) as rn_cp
        from r cross join lateral unnest(r.bcats) as cat
      ),
      pick as (select * from x where rn_cat <= 20 or (rn_cp <= 20 and platform in ('podcast', 'newsletter')))
      select ${SP_COLS}, pick.cat, pick.rn_cat, pick.rn_cp
      from pick join sponsorships s on s.id = pick.id join content_items ci on ci.id = s.content_item_id`);
    await loadCreators(catRecent.map((r) => n(r.creator_id)));
    const catCreators = await q<{ cat: string; platform: string | null; c: Num }>(sql`
      select cat, s.platform, count(distinct s.creator_id) as c
      from sponsorships s join creators c on c.id = s.creator_id join brands b on b.id = s.brand_id cross join lateral unnest(b.categories) as cat
      where ${PG} and not b.hidden and s.observed_at > now() - interval '90 days'
      group by grouping sets ((cat), (cat, s.platform))`);
    const catCreatorMap = new Map(catCreators.map((r) => [`${r.cat}:${r.platform ?? ""}`, n(r.c)]));
    const catRowsFor = (cat: string, platform?: string) =>
      catRecent
        .filter((r) => r.cat === cat && (platform ? r.platform === platform && n(r.rn_cp) <= 20 : n(r.rn_cat) <= 20))
        .map(toRow)
        .filter((x): x is SponsorshipRow => !!x);
    const programFits = (p: ProgramCard, cat: string | null, platform?: string) =>
      (!cat || p.categories.includes(cat)) && (!platform || p.platforms.length === 0 || p.platforms.includes(platform as Platform));
    for (const cat of CATEGORIES) {
      const list = publicCards.filter((c) => c.categories.includes(cat.slug)).sort(byS90);
      const programs = allProgramCards.filter((p) => programFits(p, cat.slug));
      const snap: CategorySnapshot = {
        meta,
        slug: cat.slug,
        stats: { brands: list.length, sponsorships90d: list.reduce((s, c) => s + c.sponsorships90d, 0), creators90d: catCreatorMap.get(`${cat.slug}:`) ?? 0, programsOpen: programs.filter((p) => p.status === "open").length },
        brands: list.slice(0, 100),
        newBrands: newBrandsSince(now.getTime() - 60 * DAY, list).slice(0, 12),
        smallCreatorBrands: list.filter((c) => c.smallCreatorFriendly).slice(0, 12),
        recent: catRowsFor(cat.slug),
        programs: programs.slice(0, 24),
      };
      await emit(rmKey.category(cat.slug), snap as unknown as Record<string, unknown>);
    }
    // Platform pages exist only for real categories (the routes 404 anything else); every counter on them —
    // ranking, card numbers, FAQ — is that platform's own.
    for (const platform of PLATFORM_CATS) {
      for (const cat of CATEGORIES.map((c) => c.slug)) {
        const inPlat = publicCards
          .filter((c) => c.categories.includes(cat) && (brandPlatMap.get(`${brandIdBySlug.get(c.slug)}:${platform}`)?.total ?? 0) > 0)
          .map((c) => platformCard(c, platform, brandPlatMap.get(`${brandIdBySlug.get(c.slug)}:${platform}`)));
        inPlat.sort((a, b) => b.sponsorships90d - a.sponsorships90d || b.sponsorshipsAll - a.sponsorshipsAll || a.name.localeCompare(b.name));
        const programs = allProgramCards.filter((p) => programFits(p, cat, platform));
        const snap: CategorySnapshot = {
          meta,
          slug: cat,
          stats: {
            brands: inPlat.length,
            sponsorships90d: inPlat.reduce((s, c) => s + c.sponsorships90d, 0),
            creators90d: catCreatorMap.get(`${cat}:${platform}`) ?? 0,
            programsOpen: programs.filter((p) => p.status === "open").length,
          },
          brands: inPlat.slice(0, 100),
          newBrands: newBrandsSince(now.getTime() - 60 * DAY, inPlat).slice(0, 12),
          smallCreatorBrands: inPlat.filter((c) => c.smallCreatorFriendly).slice(0, 12),
          recent: catRowsFor(cat, platform),
          programs: programs.slice(0, 24),
        };
        platformCatStats.push({ platform, slug: cat, brands: inPlat.length });
        await emit(rmKey.platformCategory(platform, cat), snap as unknown as Record<string, unknown>);
      }
    }
  });

  /* ---------- new-sponsors weeks (last 12 ISO weeks; hourly runs rebuild the last 2, whole weeks only) */
  const weeksBack = opts.full ? 12 : 2;
  const rebuildFrom = newSponsorsCutoff(now, weeksBack);
  const archiveFrom = newSponsorsCutoff(now, 12);
  const allWeeks = new Set<string>();
  for (const id of publicBrandIds) {
    const f = firstPubOf(id);
    if (f !== null && f >= archiveFrom) allWeeks.add(isoWeek(new Date(f)));
  }
  const weeksOk = await section("new-sponsors", async () => {
    const weekBrands = new Map<string, number[]>();
    for (const id of publicBrandIds) {
      const f = firstPubOf(id);
      if (f === null || f < rebuildFrom) continue;
      const w = isoWeek(new Date(f));
      weekBrands.set(w, [...(weekBrands.get(w) ?? []), id]);
    }
    const weekIds = [...weekBrands.values()].flat();
    const firstRows = weekIds.length
      ? await rowsOut(await q<SpRow>(sql`select distinct on (s.brand_id) ${SP_COLS} ${PUBLIC_FROM} and s.brand_id = any(${bigintArray(weekIds)}) order by s.brand_id, s.observed_at asc, s.id asc`))
      : [];
    const firstBySlug = new Map(firstRows.map((r) => [r.brand.slug, r]));
    for (const [week, ids] of weekBrands) {
      const brands = ids
        .map(card)
        .sort((a, b) => (firstBySlug.get(a.slug)?.observedAt ?? "").localeCompare(firstBySlug.get(b.slug)?.observedAt ?? ""))
        .map((c) => ({ ...c, firstSponsorship: firstBySlug.get(c.slug) ?? null }));
      await emit(rmKey.newSponsorsWeek(week), { meta, week, brands } satisfies NewSponsorsWeek as unknown as Record<string, unknown>);
    }
  });
  // Weeks not rebuilt this run still exist: keep them in the produced set so they are not pruned.
  for (const k of Object.keys(manifest.hashes)) if (k.startsWith(`${RM_PREFIX}new-sponsors/`) && allWeeks.has(k.slice(`${RM_PREFIX}new-sponsors/`.length, -5))) written.add(k);

  /* ---------- stats */
  const statsOk = await section("stats", async () => {
    const bySource = await q<{ key: string; name: string; last_run: string | Date | null }>(sql`
      select src.key, src.name,
        (select max(r.finished_at) from ingest_runs r where r.ok and r.stage like '%:' || case src.key
            when 'podcast_rss' then 'podcasts' when 'newsletter_rss' then 'newsletters' when 'program_page' then 'programs'
            when 'content_rewards' then 'content_rewards' when 'dub' then 'dub' when 'ats' then 'ats' when 'youtube_api' then 'youtube_queue' else src.key end) as last_run
      from sources src where src.enabled and (src.key <> 'youtube_api' or ${yt})
      order by src.key`);
    const dailyRows = await q<{ day: string | Date; metric: string; value: number }>(sql`
      select day, metric, value from stats_daily where dim = '' and metric in ('sponsorships', 'brands_new') and day >= current_date - 59 order by day`);
    const daily = new Map<string, { day: string; sponsorships: number; brandsNew: number }>();
    for (let i = 59; i >= 0; i--) {
      const d = new Date(now.getTime() - i * DAY).toISOString().slice(0, 10);
      daily.set(d, { day: d, sponsorships: 0, brandsNew: 0 });
    }
    for (const r of dailyRows) {
      const d = typeof r.day === "string" ? r.day.slice(0, 10) : new Date(r.day).toISOString().slice(0, 10);
      const e = daily.get(d);
      if (!e) continue;
      if (r.metric === "sponsorships") e.sponsorships = r.value;
      else e.brandsNew = r.value;
    }
    const median = (
      await q<{ h: number | string | null }>(sql`
        select percentile_cont(0.5) within group (order by extract(epoch from (s.detected_at - s.observed_at)) / 3600.0) as h
        from sponsorships s join creators c on c.id = s.creator_id
        where ${PG} and s.detected_at > now() - interval '30 days' and not s.late and s.detected_at >= s.observed_at`)
    )[0]?.h;
    const stats: StatsSnapshot = {
      meta,
      bySource: bySource.map((r) => ({ source: r.key, name: r.name, sponsorships: bySourceCount.get(r.key) ?? 0, lastRunAt: iso(r.last_run) })),
      byPlatform,
      daily: [...daily.values()],
      medianDetectHours: median === null || median === undefined ? null : Math.round(Number(median) * 10) / 10,
      totals: homeStats,
    };
    await emit(rmKey.stats(), stats as unknown as Record<string, unknown>);
  });

  /* ---------- brand profiles (fingerprint-scoped) */
  const childrenOf = new Map<number, number[]>();
  for (const id of publicBrandIds) {
    const p = brandById.get(id)?.parent_id;
    if (p !== null && p !== undefined && publicBrandSet.has(n(p))) childrenOf.set(n(p), [...(childrenOf.get(n(p)) ?? []), id]);
  }
  const brandFp = (id: number) => {
    const b = brandById.get(id) as BrandRow;
    const a = aggByBrand.get(id);
    return sha1(
      JSON.stringify([
        a ? [n(a.pub), n(a.fresh), n(a.pub12), iso(a.first_pub), iso(a.last_pub), n(a.promo), n(a.max_id)] : null,
        iso(b.updated_at),
        b.sponsorships_30d,
        b.sponsorships_90d,
        b.creators_90d,
        b.momentum,
        signalCounts.get(id) ?? 0,
        (progsByBrand.get(id) ?? []).map((p) => [n(p.id), p.status, iso(p.last_changed_at), iso(p.last_checked_at)?.slice(0, 10)]),
        childrenOf.get(id) ?? [],
        b.parent_id,
        publicBefore.toISOString().slice(0, 10),
      ]),
    );
  };
  // Every public brand's key is produced (written or kept) — the brand set is complete, so stale brand pages can
  // be deleted on any run.
  const brandScope = publicBrandIds.filter((id) => {
    const key = rmKey.brand((brandById.get(id) as BrandRow).slug);
    written.add(key);
    return force || manifest.fp[key] !== brandFp(id) || !manifest.hashes[key];
  });
  const brandsEnumerated = true;
  const brandsOk = await section("brands", async () => {
    for (let i = 0; i < brandScope.length && !timeUp(); i += 200) {
      const ids = brandScope.slice(i, i + 200);
      const rows = await q<SpRow & { rn: Num }>(sql`
        with r as (select ${SP_COLS}, row_number() over (partition by s.brand_id order by s.observed_at desc, s.id desc) as rn ${PUBLIC_FROM} and s.brand_id = any(${bigintArray(ids)}))
        select * from r where rn <= 60`);
      const totals = await q<{ brand_id: Num; dim: string; k: string; c: Num }>(sql`
        select s.brand_id, 'p' as dim, s.platform as k, count(*) as c from sponsorships s join creators c on c.id = s.creator_id where ${PG} and s.brand_id = any(${bigintArray(ids)}) group by s.brand_id, s.platform
        union all select s.brand_id, 'b', coalesce(c.audience_band, 'unknown'), count(*) from sponsorships s join creators c on c.id = s.creator_id where ${PG} and s.brand_id = any(${bigintArray(ids)}) group by s.brand_id, coalesce(c.audience_band, 'unknown')
        union all select s.brand_id, 'k', s.kind, count(*) from sponsorships s join creators c on c.id = s.creator_id where ${PG} and s.brand_id = any(${bigintArray(ids)}) group by s.brand_id, s.kind
        union all select s.brand_id, 'm', to_char(date_trunc('month', s.observed_at), 'YYYY-MM'), count(*) from sponsorships s join creators c on c.id = s.creator_id
          where ${PG} and s.brand_id = any(${bigintArray(ids)}) and s.observed_at >= date_trunc('month', now()) - interval '11 months' group by s.brand_id, to_char(date_trunc('month', s.observed_at), 'YYYY-MM')`);
      const tops = await q<{ brand_id: Num; creator_id: Num; cnt: Num; last: string | Date }>(sql`
        with t as (
          select s.brand_id, s.creator_id, count(*) as cnt, max(s.observed_at) as last,
            row_number() over (partition by s.brand_id order by count(*) desc, max(s.observed_at) desc) as rn
          ${PUBLIC_FROM} and s.brand_id = any(${bigintArray(ids)})
          group by s.brand_id, s.creator_id
        ) select brand_id, creator_id, cnt, last from t where rn <= 12`);
      await loadCreators([...rows, ...tops].map((r) => n(r.creator_id)));
      for (const id of ids) {
        if (timeUp()) break;
        const b = brandById.get(id) as BrandRow;
        const a = aggByBrand.get(id);
        const c = card(id);
        const t = totals.filter((x) => n(x.brand_id) === id);
        const pick = (dim: string) => Object.fromEntries(t.filter((x) => x.dim === dim).map((x) => [x.k, n(x.c)]));
        const parent = b.parent_id !== null && publicBrandSet.has(n(b.parent_id)) ? ref(brandById.get(n(b.parent_id)) as BrandRow) : null;
        const related = publicCards
          .filter((o) => o.slug !== b.slug && o.categories.some((x) => c.categories.includes(x) && x !== "other"))
          .map((o) => ({ o, overlap: o.categories.filter((x) => c.categories.includes(x)).length }))
          .sort((x, y) => y.overlap - x.overlap || byS90(x.o, y.o))
          .slice(0, 8)
          .map((x) => x.o);
        const profile: BrandProfile = {
          meta,
          brand: {
            ...c,
            website: b.website,
            description: b.description,
            partnerUrl: b.partner_url,
            contactEmail: b.contact_email,
            parent,
            children: (childrenOf.get(id) ?? []).map((cid) => ref(brandById.get(cid) as BrandRow)),
          },
          sponsorships: rows.filter((r) => n(r.brand_id) === id).map(toRow).filter((x): x is SponsorshipRow => !!x),
          freshCount: n(a?.fresh),
          signalCount: signalCounts.get(id) ?? 0,
          totals: {
            byPlatform: pick("p"),
            byBand: pick("b"),
            byKind: pick("k"),
            byMonth: monthSeries(new Map(t.filter((x) => x.dim === "m").map((x) => [x.k, n(x.c)])), now),
          },
          topCreators: tops
            .filter((x) => n(x.brand_id) === id)
            .map((x) => {
              const cr = creatorCache.get(n(x.creator_id));
              return cr ? { ...creatorRef(cr), count: n(x.cnt), lastObservedAt: new Date(x.last).toISOString() } : null;
            })
            .filter((x): x is CreatorRef & { count: number; lastObservedAt: string } => !!x),
          promoCodes: n(a?.promo),
          programs: (progsByBrand.get(id) ?? []).map(programCard),
          related,
          indexable: indexableBrands.has(b.slug),
        };
        const key = rmKey.brand(b.slug);
        await emit(key, profile as unknown as Record<string, unknown>);
        manifest.fp[key] = brandFp(id);
      }
    }
  });

  /* ---------- creator profiles (fingerprint-scoped) */
  let creatorsEnumerated = false;
  const creatorsOk = await section("creators", async () => {
    if (!timeUp()) {
      const cAggs = await q<{ creator_id: Num; pub: Num; fresh: Num; last_pub: string | Date | null; max_id: Num | null }>(sql`
        select s.creator_id,
          count(*) filter (where s.observed_at <= ${pb}) as pub,
          count(*) filter (where s.observed_at > ${pb}) as fresh,
          max(s.observed_at) filter (where s.observed_at <= ${pb}) as last_pub,
          max(s.id) filter (where s.observed_at <= ${pb}) as max_id
        from sponsorships s join creators c on c.id = s.creator_id join brands b on b.id = s.brand_id
        where ${PG} and not b.hidden
        group by s.creator_id
        having count(*) filter (where s.observed_at <= ${pb}) > 0`);
      await loadCreators(cAggs.map((r) => n(r.creator_id)));
      const cFp = (r: (typeof cAggs)[number]) => {
        const c = creatorCache.get(n(r.creator_id));
        return sha1(JSON.stringify([n(r.pub), n(r.fresh), iso(r.last_pub), n(r.max_id), c ? iso(c.updated_at) : null]));
      };
      const scope = cAggs.filter((r) => {
        const c = creatorCache.get(n(r.creator_id));
        if (!c) return false;
        const key = rmKey.creator(c.slug);
        written.add(key);
        return force || manifest.fp[key] !== cFp(r) || !manifest.hashes[key];
      });
      // The public creator set is complete from here on (pages not rebuilt this run keep their key).
      creatorsEnumerated = true;
      for (let i = 0; i < scope.length && !timeUp(); i += 300) {
        const chunk = scope.slice(i, i + 300);
        const ids = chunk.map((r) => n(r.creator_id));
        const rows = await q<SpRow & { rn: Num }>(sql`
          with r as (select ${SP_COLS}, row_number() over (partition by s.creator_id order by s.observed_at desc, s.id desc) as rn ${PUBLIC_FROM} and s.creator_id = any(${bigintArray(ids)}))
          select * from r where rn <= 40`);
        const sponsors = await q<{ creator_id: Num; brand_id: Num; cnt: Num; last: string | Date }>(sql`
          select s.creator_id, s.brand_id, count(*) as cnt, max(s.observed_at) as last ${PUBLIC_FROM} and s.creator_id = any(${bigintArray(ids)})
          group by s.creator_id, s.brand_id`);
        for (const r of chunk) {
          if (timeUp()) break;
          const id = n(r.creator_id);
          const c = creatorCache.get(id) as CreatorRow;
          const profile: CreatorProfile = {
            meta,
            creator: { ...creatorRef(c), url: c.url, author: c.author, categories: c.categories ?? [], language: c.language, sponsorshipsAll: c.sponsorships_all },
            sponsors: sponsors
              .filter((x) => n(x.creator_id) === id && brandById.has(n(x.brand_id)))
              .sort((x, y) => n(y.cnt) - n(x.cnt) || new Date(y.last).getTime() - new Date(x.last).getTime())
              .map((x) => {
                const b = brandById.get(n(x.brand_id)) as BrandRow;
                return { ...ref(b), count: n(x.cnt), lastObservedAt: new Date(x.last).toISOString(), categories: b.categories ?? [] };
              }),
            sponsorships: rows.filter((x) => n(x.creator_id) === id).map(toRow).filter((x): x is SponsorshipRow => !!x),
            freshCount: n(r.fresh),
          };
          const key = rmKey.creator(c.slug);
          await emit(key, profile as unknown as Record<string, unknown>);
          manifest.fp[key] = cFp(r);
        }
      }
    }
  });

  /* ---------- sitemap (only pages the routes index: categories with ≥ MIN_INDEXABLE_BRANDS brands) */
  let sitemapOk = false;
  if (catsOk) {
    sitemapOk = await section("sitemap", async () => {
      const lastmod = now.toISOString().slice(0, 10);
      const sitemap: SitemapIndex = {
        meta,
        brands: publicBrandIds
          .map((id) => brandById.get(id) as BrandRow)
          .filter((b) => indexableBrands.has(b.slug))
          .map((b) => ({ slug: b.slug, lastmod: card(n(b.id)).lastSeenAt ?? new Date(b.updated_at).toISOString() })),
        programs: allProgramCards.map((p) => ({ slug: p.slug, lastmod: p.lastChangedAt ?? p.firstSeenAt })),
        categories: sitemapCategorySlugs(catSummary, platformCatStats).map((slug) => ({ slug, lastmod })),
        newSponsorWeeks: [...allWeeks].sort().reverse(),
      };
      await emit(rmKey.sitemap(), sitemap as unknown as Record<string, unknown>);
    });
  }
  if (!sitemapOk) written.add(rmKey.sitemap()); // keep the previous sitemap

  /* ---------- prune: brand / creator pages every run (both sets are complete); the rest on clean full runs */
  const clean = homeOk && catsOk && weeksOk && statsOk && brandsOk && creatorsOk && sitemapOk;
  const stale = prunableKeys(Object.keys(manifest.hashes), written, { all: !!opts.full && clean && !timeUp(), brands: brandsEnumerated, creators: creatorsEnumerated });
  for (const key of stale) {
    try {
      await deleteKey(key);
    } catch (e) {
      result.errors.push(`delete ${key}`);
      console.error(`[publish] delete ${key} failed: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300));
      continue;
    }
    delete manifest.hashes[key];
    delete manifest.fp[key];
    changedKeys.push(key);
    result.deleted++;
  }

  manifest.lastPublishedAt = now.toISOString();
  if (force && !timeUp()) manifest.forcedAt = now.toISOString();
  await putJson(MANIFEST_KEY, manifest);
  result.changedPaths = [...new Set(changedKeys.map((k) => pathForKey(k, indexableBrands)).filter((p): p is string => !!p))];
  return result;
}
