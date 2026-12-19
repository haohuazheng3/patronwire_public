/**
 * Intel events: one row per alert-worthy fact, idempotent through a stable dedupe key (ON CONFLICT DO NOTHING).
 *
 * Sponsorship-derived kinds (computed against the brand's history BEFORE the new rows):
 *  - sponsorship          every new sponsorship                                   sp:<brand>:<item>
 *  - brand_new            the brand's first sponsorship ever (never from backfill) brand_new:<brand>
 *  - brand_back           previous sponsorship ≥90 days before this one            brand_back:<brand>:<day>
 *  - brand_new_platform   first sponsorship on this platform (brand seen before)   brand_new_platform:<brand>:<platform>
 *  - small_creator        nano/micro creator, brand's first in that band in 90 d    small_creator:<brand>:<band>:<day>
 *  - spend_burst          ≥4 distinct creators in 14 days                          spend_burst:<brand>:<14-day bucket>
 * Program kinds (program_opened/closed/changed, campaign_new, campaign_budget_low) and hiring are built by their
 * stages with insertEvents().
 *
 * backfill = the item was published >7 days before we saw it, or the creator was added <48 h ago (first import):
 * such events appear in feeds but are never pushed. YouTube-API rows are excluded from cross-creator aggregates
 * (brand_new / back / burst / small_creator) unless YT_DERIVED_PUBLIC=1.
 */
import { sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { BrandMini } from "./brands";
import { bigintArray } from "./sqlx";
import { env } from "@/lib/env";

export const DAY_MS = 86_400_000;
export const BACKFILL_AGE_MS = 7 * DAY_MS;
export const NEW_CREATOR_MS = 48 * 3_600_000;

export type EventInsert = typeof schema.intelEvents.$inferInsert;

export function ytDerivedPublic(): boolean {
  return env.ytDerivedPublic();
}

export function isBackfill(publishedAt: Date | null, detectedAt: Date, creatorCreatedAt: Date | null, firstPoll = false): boolean {
  if (firstPoll) return true;
  if (publishedAt && detectedAt.getTime() - publishedAt.getTime() > BACKFILL_AGE_MS) return true;
  if (creatorCreatedAt && detectedAt.getTime() - creatorCreatedAt.getTime() < NEW_CREATOR_MS) return true;
  return false;
}

export function isLate(publishedAt: Date | null, detectedAt: Date): boolean {
  return !!publishedAt && detectedAt.getTime() - publishedAt.getTime() > BACKFILL_AGE_MS;
}

const day = (d: Date) => d.toISOString().slice(0, 10);

export async function insertEvents(rows: EventInsert[]): Promise<number> {
  if (!rows.length) return 0;
  let n = 0;
  for (let i = 0; i < rows.length; i += 200) {
    const chunk = rows.slice(i, i + 200).map((r) => ({ ...r, title: r.title.slice(0, 200) }));
    const res = await db().insert(schema.intelEvents).values(chunk).onConflictDoNothing({ target: schema.intelEvents.dedupeKey }).returning({ id: schema.intelEvents.id });
    n += res.length;
  }
  return n;
}

export interface NewSponsorship {
  id: number;
  brandId: number;
  creatorId: number;
  contentItemId: number;
  platform: string;
  source: string;
  observedAt: Date;
  detectedAt: Date;
  confidence: number;
  kind: string;
  backfill: boolean;
}

export interface EventCreator {
  id: number;
  title: string;
  categories: string[];
  audienceBand: string | null;
}

interface BrandHistory {
  brand_id: number;
  prev_count: number;
  prev_last: Date | null;
  prev_platforms: string[] | null;
  band_recent: string[] | null;
  creators14: number;
}

/** Events for freshly inserted sponsorships (one creator, one batch). */
export async function emitSponsorshipEvents(rows: NewSponsorship[], creator: EventCreator, brands: Map<number, BrandMini>): Promise<number> {
  if (!rows.length) return 0;
  const brandIds = [...new Set(rows.map((r) => r.brandId))];
  const newIds = rows.map((r) => r.id);
  const yt = ytDerivedPublic();
  const res = await db().execute(sql`
    select s.brand_id,
      count(*) filter (where s.id <> all(${bigintArray(newIds)}))::int as prev_count,
      max(s.observed_at) filter (where s.id <> all(${bigintArray(newIds)})) as prev_last,
      array_agg(distinct s.platform) filter (where s.id <> all(${bigintArray(newIds)})) as prev_platforms,
      array_agg(distinct c.audience_band) filter (where s.id <> all(${bigintArray(newIds)}) and s.observed_at > now() - interval '90 days') as band_recent,
      count(distinct s.creator_id) filter (where s.observed_at > now() - interval '14 days')::int as creators14
    from sponsorships s join creators c on c.id = s.creator_id
    where s.brand_id = any(${bigintArray(brandIds)}) and s.status = 'active' and not s.hidden
      and (${yt} or s.source <> 'youtube_api')
    group by s.brand_id`);
  const hist = new Map<number, BrandHistory>();
  for (const r of res.rows as unknown as BrandHistory[]) hist.set(Number(r.brand_id), { ...r, prev_last: r.prev_last ? new Date(r.prev_last) : null });

  const out: EventInsert[] = [];
  const band = creator.audienceBand ?? "unknown";
  const seenBrandInBatch = new Set<number>();
  for (const r of rows.sort((a, b) => a.observedAt.getTime() - b.observedAt.getTime())) {
    const b = brands.get(r.brandId);
    if (!b) continue;
    const h = hist.get(r.brandId);
    const categories = [...new Set([...b.categories, ...creator.categories])];
    const base = {
      brandId: r.brandId,
      creatorId: r.creatorId,
      sponsorshipId: r.id,
      platform: r.platform,
      parentBrandId: b.parentId,
      categories,
      audienceBand: band,
      confidence: r.confidence,
      occurredAt: r.observedAt,
      backfill: r.backfill,
    };
    out.push({ ...base, kind: "sponsorship", dedupeKey: `sp:${r.brandId}:${r.contentItemId}`, title: `${b.name} sponsored ${creator.title}`, detail: { kind: r.kind, source: r.source } });
    const ytRow = r.source === "youtube_api" && !yt;
    if (ytRow) continue; // no cross-creator facts from YouTube rows without the derived-data amendment
    const prevCount = (h?.prev_count ?? 0) + (seenBrandInBatch.has(r.brandId) ? 1 : 0);
    if (prevCount === 0 && !r.backfill) {
      out.push({ ...base, kind: "brand_new", dedupeKey: `brand_new:${r.brandId}`, title: `${b.name} started sponsoring creators`, detail: { firstCreator: creator.title } });
    }
    if (h?.prev_last && r.observedAt.getTime() - h.prev_last.getTime() >= 90 * DAY_MS && !r.backfill) {
      out.push({ ...base, kind: "brand_back", dedupeKey: `brand_back:${r.brandId}:${day(r.observedAt)}`, title: `${b.name} is sponsoring again`, detail: { gapDays: Math.round((r.observedAt.getTime() - h.prev_last.getTime()) / DAY_MS) } });
    }
    if (prevCount > 0 && h && !(h.prev_platforms ?? []).includes(r.platform) && !r.backfill) {
      out.push({ ...base, kind: "brand_new_platform", dedupeKey: `brand_new_platform:${r.brandId}:${r.platform}`, title: `${b.name} sponsored a ${r.platform} for the first time`, detail: { platform: r.platform } });
    }
    if ((band === "nano" || band === "micro") && !(h?.band_recent ?? []).includes(band) && !r.backfill) {
      out.push({ ...base, kind: "small_creator", dedupeKey: `small_creator:${r.brandId}:${band}:${day(r.observedAt)}`, title: `${b.name} sponsored a ${band === "nano" ? "creator under 10k" : "creator under 100k"}`, detail: { band } });
    }
    if ((h?.creators14 ?? 0) >= 4 && Date.now() - r.observedAt.getTime() < 14 * DAY_MS) {
      const bucket = Math.floor(r.observedAt.getTime() / (14 * DAY_MS));
      out.push({ ...base, kind: "spend_burst", dedupeKey: `spend_burst:${r.brandId}:${bucket}`, title: `${b.name} sponsored ${h?.creators14} creators in 14 days`, detail: { creators14: h?.creators14 ?? 0 } });
    }
    seenBrandInBatch.add(r.brandId);
  }
  return insertEvents(out);
}
