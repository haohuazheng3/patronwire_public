/**
 * Detections → rows. Shared by every content source (podcast and newsletter feeds, the YouTube queue): maps
 * candidates to brands, writes content_items ONLY for items with at least one sponsorship, upserts sponsorships in
 * one multi-row statement per batch, emits events for the rows that are new, and queues unknown domains (promoting
 * a domain to a brand once two creators carry it). Idempotent: re-processing an item updates the same rows, and
 * plans for the same item (a feed repeating a guid) are merged first — one multi-row upsert must never touch the
 * same row twice. Every row cites a source: the item URL, else the creator's public page (ItemInfo.sourceUrl).
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { createBrandFromDomain, lookupBrands, mapCandidates, recordUnknownDomains, candidateKey, type BrandMini, type CandidateFile, type MappedCandidate, type Sighting } from "./brands";
import type { SponsorCandidate } from "./detect";
import { emitSponsorshipEvents, isLate, type NewSponsorship } from "./events";
import { Fetcher } from "./fetcher";
import { bigintArray } from "./sqlx";
import { getJson } from "@/lib/readmodel/store";
import { env } from "@/lib/env";

export interface CreatorCtx {
  id: number;
  platform: string;
  title: string;
  categories: string[];
  audienceBand: string | null;
  createdAt: Date | null;
  /** sources.key of the rows written for this creator. */
  source: string;
  /**
   * The item text is the whole source (YouTube API refresh): an item's active rows for brands no longer detected
   * in it are marked source_gone and hidden.
   */
  replaceItemRows?: boolean;
}

export interface ItemInfo {
  externalId: string;
  title: string;
  url: string | null;
  /** Cited as the sponsorship's source when `url` is null: the show / newsletter page (never an enclosure). */
  sourceUrl?: string | null;
  publishedAt: Date | null;
  descHash: string | null;
  paidPlacement?: boolean | null;
  refreshedAt?: Date | null;
}

export interface ItemDetection {
  item: ItemInfo;
  candidates: SponsorCandidate[];
  backfill: boolean;
}

export interface StoreResult {
  items: number;
  sponsorships: number;
  newSponsorships: number;
  events: number;
  unknownDomains: number;
  promoted: number;
  brandIds: number[];
  /** externalIds of the content items written (items that still carry at least one mapped sponsor). */
  itemExternalIds: string[];
  /** Rows retracted because their brand is no longer in the item (replaceItemRows). */
  retracted: number;
}

const emptyResult = (): StoreResult => ({ items: 0, sponsorships: 0, newSponsorships: 0, events: 0, unknownDomains: 0, promoted: 0, brandIds: [], itemExternalIds: [], retracted: 0 });

function mergeResult(a: StoreResult, b: StoreResult): StoreResult {
  return {
    items: a.items + b.items,
    sponsorships: a.sponsorships + b.sponsorships,
    newSponsorships: a.newSponsorships + b.newSponsorships,
    events: a.events + b.events,
    unknownDomains: a.unknownDomains + b.unknownDomains,
    promoted: a.promoted + b.promoted,
    brandIds: [...new Set([...a.brandIds, ...b.brandIds])],
    itemExternalIds: [...new Set([...a.itemExternalIds, ...b.itemExternalIds])],
    retracted: a.retracted + b.retracted,
  };
}

export interface RowPlan {
  item: ItemInfo;
  backfill: boolean;
  rows: MappedCandidate[];
}

/**
 * One plan per stored item key (externalId cut to the stored 200 chars): rows are unioned keeping the best row per
 * brand, backfill only when every copy was backfill. Postgres rejects an ON CONFLICT upsert that touches the same
 * row twice, so duplicates would fail the creator's whole batch.
 */
export function mergePlans(plans: RowPlan[]): RowPlan[] {
  const byKey = new Map<string, RowPlan>();
  for (const p of plans) {
    const key = p.item.externalId.slice(0, 200);
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, { ...p, rows: [...p.rows] });
      continue;
    }
    const best = new Map(prev.rows.map((r) => [r.brand.id, r]));
    for (const r of p.rows) {
      const cur = best.get(r.brand.id);
      if (!cur || r.confidence > cur.confidence) best.set(r.brand.id, r);
    }
    byKey.set(key, { item: { ...prev.item, url: prev.item.url ?? p.item.url, sourceUrl: prev.item.sourceUrl ?? p.item.sourceUrl }, backfill: prev.backfill && p.backfill, rows: [...best.values()] });
  }
  return [...byKey.values()];
}

/** Write content items + sponsorships for items that have mapped rows; emit events for new rows. */
export async function storeRows(creator: CreatorCtx, plans: RowPlan[]): Promise<StoreResult> {
  const result = emptyResult();
  const withRows = mergePlans(plans.filter((p) => p.rows.length > 0));
  if (!withRows.length) return result;
  const now = new Date();
  const itemValues = withRows.map((p) => ({
    creatorId: creator.id,
    platform: creator.platform,
    externalId: p.item.externalId.slice(0, 200),
    title: p.item.title.slice(0, 300),
    url: p.item.url?.slice(0, 1000) ?? null,
    publishedAt: p.item.publishedAt,
    paidPlacement: p.item.paidPlacement ?? null,
    descHash: p.item.descHash,
    parsedAt: now,
    sponsorCount: p.rows.length,
    refreshedAt: p.item.refreshedAt ?? null,
  }));
  const items = await db()
    .insert(schema.contentItems)
    .values(itemValues)
    .onConflictDoUpdate({
      target: [schema.contentItems.creatorId, schema.contentItems.externalId],
      set: {
        title: sql`excluded.title`,
        url: sql`excluded.url`,
        publishedAt: sql`coalesce(excluded.published_at, ${schema.contentItems.publishedAt})`,
        paidPlacement: sql`coalesce(excluded.paid_placement, ${schema.contentItems.paidPlacement})`,
        descHash: sql`excluded.desc_hash`,
        parsedAt: sql`excluded.parsed_at`,
        sponsorCount: sql`greatest(excluded.sponsor_count, ${schema.contentItems.sponsorCount})`,
        refreshedAt: sql`coalesce(excluded.refreshed_at, ${schema.contentItems.refreshedAt})`,
      },
    })
    .returning({ id: schema.contentItems.id, externalId: schema.contentItems.externalId });
  result.items = items.length;
  result.itemExternalIds = items.map((i) => i.externalId);
  const itemId = new Map(items.map((i) => [i.externalId, i.id]));
  const itemIds = items.map((i) => i.id);
  const existing = await db()
    .select({ brandId: schema.sponsorships.brandId, contentItemId: schema.sponsorships.contentItemId })
    .from(schema.sponsorships)
    .where(inArray(schema.sponsorships.contentItemId, itemIds));
  const existed = new Set(existing.map((e) => `${e.brandId}:${e.contentItemId}`));

  const values: (typeof schema.sponsorships.$inferInsert)[] = [];
  const meta = new Map<string, { backfill: boolean }>();
  const brands = new Map<number, BrandMini>();
  for (const p of withRows) {
    const ciid = itemId.get(p.item.externalId.slice(0, 200));
    if (!ciid) continue;
    for (const r of p.rows) {
      brands.set(r.brand.id, r.brand);
      meta.set(`${r.brand.id}:${ciid}`, { backfill: p.backfill });
      values.push({
        brandId: r.brand.id,
        creatorId: creator.id,
        contentItemId: ciid,
        platform: creator.platform,
        source: creator.source,
        kind: r.cand.kind,
        confidence: r.confidence,
        signals: r.cand.signals,
        evidence: r.cand.evidence.slice(0, 280),
        evidenceUrl: (p.item.url ?? p.item.sourceUrl)?.slice(0, 1000) ?? null,
        linkUrl: r.cand.linkUrl?.slice(0, 1000) ?? null,
        landingDomain: r.cand.domain,
        promoCode: r.cand.promoCode?.slice(0, 40) ?? null,
        observedAt: p.item.publishedAt ?? now,
        detectedAt: now,
        late: isLate(p.item.publishedAt, now),
      });
    }
  }
  if (!values.length) return result;
  const upserted = await db()
    .insert(schema.sponsorships)
    .values(values)
    .onConflictDoUpdate({
      target: [schema.sponsorships.brandId, schema.sponsorships.contentItemId],
      set: {
        confidence: sql`greatest(excluded.confidence, ${schema.sponsorships.confidence})`,
        signals: sql`excluded.signals`,
        kind: sql`excluded.kind`,
        evidence: sql`excluded.evidence`,
        evidenceUrl: sql`coalesce(excluded.evidence_url, ${schema.sponsorships.evidenceUrl})`,
        linkUrl: sql`coalesce(excluded.link_url, ${schema.sponsorships.linkUrl})`,
        landingDomain: sql`coalesce(excluded.landing_domain, ${schema.sponsorships.landingDomain})`,
        promoCode: sql`coalesce(excluded.promo_code, ${schema.sponsorships.promoCode})`,
        observedAt: sql`excluded.observed_at`,
      },
      setWhere: sql`${schema.sponsorships.status} = 'active'`,
    })
    .returning({
      id: schema.sponsorships.id,
      brandId: schema.sponsorships.brandId,
      contentItemId: schema.sponsorships.contentItemId,
      observedAt: schema.sponsorships.observedAt,
      detectedAt: schema.sponsorships.detectedAt,
      confidence: schema.sponsorships.confidence,
      kind: schema.sponsorships.kind,
    });
  result.sponsorships = upserted.length;
  result.brandIds = [...brands.keys()];
  if (creator.replaceItemRows && upserted.length) {
    const retracted = await db()
      .update(schema.sponsorships)
      // The source text no longer carries them: drop the copied text too (YouTube API data is never kept stale).
      .set({ status: "source_gone", hidden: true, evidence: null, linkUrl: null, promoCode: null })
      .where(
        and(
          inArray(schema.sponsorships.contentItemId, itemIds),
          eq(schema.sponsorships.status, "active"),
          sql`${schema.sponsorships.id} <> all(${bigintArray(upserted.map((u) => u.id))})`,
        ),
      )
      .returning({ id: schema.sponsorships.id });
    result.retracted = retracted.length;
  }
  const fresh: NewSponsorship[] = upserted
    .filter((u) => !existed.has(`${u.brandId}:${u.contentItemId}`))
    .map((u) => ({
      id: u.id,
      brandId: u.brandId,
      creatorId: creator.id,
      contentItemId: u.contentItemId,
      platform: creator.platform,
      source: creator.source,
      observedAt: u.observedAt,
      detectedAt: u.detectedAt,
      confidence: u.confidence,
      kind: u.kind,
      backfill: meta.get(`${u.brandId}:${u.contentItemId}`)?.backfill ?? true,
    }));
  result.newSponsorships = fresh.length;
  result.events = await emitSponsorshipEvents(fresh, creator, brands);
  return result;
}

/** The full path for one creator's batch of item detections. */
export async function storeDetections(creator: CreatorCtx, dets: ItemDetection[], f: Fetcher): Promise<StoreResult> {
  const all = dets.flatMap((d) => d.candidates);
  if (!all.length) return emptyResult();
  const idx = await lookupBrands(all);
  const plans: RowPlan[] = [];
  const sightings: Sighting[] = [];
  const at = new Date().toISOString();
  for (const d of dets) {
    const { mapped, unknown } = mapCandidates(d.candidates, idx);
    plans.push({ item: d.item, backfill: d.backfill, rows: mapped });
    for (const c of unknown) {
      sightings.push({
        creatorId: creator.id,
        platform: creator.platform,
        source: creator.source,
        itemExternalId: d.item.externalId,
        itemTitle: d.item.title.slice(0, 300),
        itemUrl: d.item.url,
        sourceUrl: d.item.sourceUrl ?? null,
        publishedAt: d.item.publishedAt?.toISOString() ?? null,
        backfill: d.backfill,
        at,
        cand: { domain: c.domain, brandName: c.brandName, kind: c.kind, signals: c.signals, confidence: c.confidence, evidence: c.evidence, linkUrl: c.linkUrl, promoCode: c.promoCode, disclosed: c.disclosed },
      });
    }
  }
  let result = await storeRows(creator, plans);
  // YouTube-API sightings never promote brands on their own (no cross-channel derived data before the amendment).
  const promotable = creator.source === "youtube_api" && !env.ytDerivedPublic() ? [] : sightings;
  if (promotable.length) {
    const { qualified, recorded } = await recordUnknownDomains(promotable);
    result.unknownDomains = recorded;
    for (const q of qualified) {
      if (f.remainingMs() < 20_000) break;
      const r = await promoteFile(q.domain, q.file, f);
      if (r) result = mergeResult(result, r);
    }
  }
  return result;
}

/** Turn a candidate's stored sightings into rows for a (new) brand. */
export async function promoteFile(domain: string, file: CandidateFile, f: Fetcher): Promise<StoreResult | null> {
  const hint = file.sightings.find((s) => s.cand.brandName)?.cand.brandName ?? null;
  const brand = await createBrandFromDomain(domain, f, hint);
  if (!brand) return null;
  let result = emptyResult();
  result.promoted = 1;
  const byCreator = new Map<number, Sighting[]>();
  for (const s of file.sightings) byCreator.set(s.creatorId, [...(byCreator.get(s.creatorId) ?? []), s]);
  const creators = await db()
    .select({ id: schema.creators.id, platform: schema.creators.platform, title: schema.creators.title, categories: schema.creators.categories, audienceBand: schema.creators.audienceBand, createdAt: schema.creators.createdAt })
    .from(schema.creators)
    .where(inArray(schema.creators.id, [...byCreator.keys()]));
  for (const c of creators) {
    const list = byCreator.get(c.id) ?? [];
    const source = list[0]?.source ?? (c.platform === "podcast" ? "podcast_rss" : "newsletter_rss");
    const plans: RowPlan[] = list.map((s) => ({
      item: { externalId: s.itemExternalId, title: s.itemTitle, url: s.itemUrl, sourceUrl: s.sourceUrl ?? null, publishedAt: s.publishedAt ? new Date(s.publishedAt) : null, descHash: null },
      backfill: s.backfill,
      rows: [
        {
          brand,
          confidence: Math.min(100, s.cand.confidence),
          cand: { key: domain, domain, brandName: s.cand.brandName, kind: s.cand.kind, signals: s.cand.signals, confidence: s.cand.confidence, evidence: s.cand.evidence, linkUrl: s.cand.linkUrl, rawUrl: s.cand.linkUrl, promoCode: s.cand.promoCode, needsResolve: false, network: null, merchantKey: null, nameHint: null, disclosed: s.cand.disclosed },
        },
      ],
    }));
    result = mergeResult(result, await storeRows({ id: c.id, platform: c.platform, title: c.title, categories: c.categories, audienceBand: c.audienceBand, createdAt: c.createdAt, source }, plans));
  }
  return result;
}

/**
 * Admin action: promote a queued domain to a brand now and attach its stored sightings. Returns the brand slug,
 * or null when the domain is parked / infrastructure / unreachable.
 */
export async function promoteDomainCandidate(domain: string): Promise<{ slug: string; rows: number } | null> {
  const f = new Fetcher({ deadline: Date.now() + 60_000 });
  const file = (await getJson<CandidateFile>(candidateKey(domain), { noCache: true })) ?? { domain, sightings: [] };
  const r = await promoteFile(domain, file, f);
  if (!r) return null;
  const [b] = await db().select({ slug: schema.brands.slug }).from(schema.brands).where(eq(schema.brands.domain, domain)).limit(1);
  return b ? { slug: b.slug, rows: r.sponsorships } : null;
}

/** Hide rows whose content disappeared (YouTube refresh, feed item removed). */
export async function markSourceGone(creatorId: number, externalIds: string[], opts: { clearText?: boolean } = {}): Promise<number> {
  if (!externalIds.length) return 0;
  const items = await db()
    .select({ id: schema.contentItems.id })
    .from(schema.contentItems)
    .where(and(eq(schema.contentItems.creatorId, creatorId), inArray(schema.contentItems.externalId, externalIds)));
  if (!items.length) return 0;
  const res = await db()
    .update(schema.sponsorships)
    .set(opts.clearText ? { status: "source_gone", hidden: true, evidence: null, linkUrl: null, promoCode: null } : { status: "source_gone", hidden: true })
    .where(inArray(schema.sponsorships.contentItemId, items.map((i) => i.id)))
    .returning({ id: schema.sponsorships.id });
  return res.length;
}
