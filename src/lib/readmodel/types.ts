/**
 * The public read model: JSON snapshots the ingest pipeline publishes after every run (lib/intel → lib/readmodel/
 * publish.ts) and public pages read (lib/readmodel/store.ts). Public traffic never touches Neon: Neon free has
 * 100 CU-h a month and wakes on any query, so crawlers hitting ISR regenerations would keep it awake 24/7.
 *
 * PUBLIC WINDOW: snapshots hold only what a visitor / free member may see —
 *  - sponsorship rows whose observedAt is at least PUBLIC_DELAY_DAYS old;
 *  - brands with at least one such row (a brand first seen inside the window is "fresh" and paid-only);
 *  - no spend signals (Pro feature) except their count;
 *  - aggregate counters (sponsorships30d…) may count everything — they reveal no individual fact.
 * Fresh rows for paid members come from Neon through signed-in API routes (lib/public/live.ts).
 *
 * Keys: see rmKey below (all under "rm/v1/"). Platform-category snapshots reuse CategorySnapshot with only that
 * platform's rows. YouTube-sourced rows stay out of every snapshot until YT_DERIVED_PUBLIC=1 (YouTube API policy
 * III.E.2/III.E.4: no cross-channel aggregation or derived data without the derived-metrics amendment).
 */
import type { AudienceBand, EventKind, Platform, SponsorshipKind } from "@/lib/intel/taxonomy";

export const RM_PREFIX = "rm/v1/";
export const PUBLIC_DELAY_DAYS = 7;

export const rmKey = {
  home: () => `${RM_PREFIX}home.json`,
  brands: () => `${RM_PREFIX}brands.json`,
  brand: (slug: string) => `${RM_PREFIX}brand/${slug}.json`,
  creator: (slug: string) => `${RM_PREFIX}creator/${slug}.json`,
  category: (slug: string) => `${RM_PREFIX}category/${slug}.json`,
  feed: () => `${RM_PREFIX}feed.json`,
  programs: () => `${RM_PREFIX}programs.json`,
  sitemap: () => `${RM_PREFIX}sitemap.json`,
  newSponsorsWeek: (week: string) => `${RM_PREFIX}new-sponsors/${week}.json`,
  stats: () => `${RM_PREFIX}stats.json`,
  /** Per-platform sponsor lists by category: podcast-sponsors/<cat>.json, newsletter-sponsors/<cat>.json */
  platformCategory: (platform: "podcast" | "newsletter", cat: string) => `${RM_PREFIX}${platform}-sponsors/${cat}.json`,
};

export interface RmMeta {
  /** ISO time the snapshot was written. */
  generatedAt: string;
  /** Rows newer than this ISO instant are withheld (generatedAt − PUBLIC_DELAY_DAYS). */
  publicBefore: string;
}

export interface BrandRef {
  slug: string;
  name: string;
  domain: string;
}

export interface BrandCard extends BrandRef {
  logoUrl: string | null;
  categories: string[];
  momentum: "active" | "cooling" | "dormant" | "new";
  sponsorships30d: number;
  sponsorships90d: number;
  sponsorshipsAll: number;
  creators90d: number;
  platforms: Platform[];
  smallCreatorFriendly: boolean;
  hasOpenProgram: boolean;
  firstSeenAt: string;
  lastSeenAt: string | null;
  /** Set on platform category pages: sponsorships30d/90d/All and creators90d count only this platform's rows.
   *  Absent = every platform. */
  countsScope?: Platform;
}

export interface CreatorRef {
  slug: string;
  title: string;
  platform: Platform;
  audienceBand: AudienceBand;
  imageUrl: string | null;
}

export interface SponsorshipRow {
  id: number;
  brand: BrandRef;
  creator: CreatorRef;
  kind: SponsorshipKind;
  confidence: number;
  signals: string[];
  /** ≤280-char snippet around the match, from the public source. */
  evidence: string | null;
  evidenceUrl: string | null;
  contentTitle: string;
  contentUrl: string | null;
  promoCode: string | null;
  observedAt: string;
  detectedAt: string;
}

export interface ProgramCard {
  slug: string;
  brand: BrandRef;
  title: string;
  url: string;
  applyUrl: string | null;
  kind: "creator_paid" | "cpm_campaign" | "affiliate" | "ambassador" | "ugc" | "credits_only";
  platformHost: string;
  payModel: "flat_fee" | "cpm" | "rev_share" | "cpa" | "cpl" | "product_only" | "hybrid" | "unknown";
  payMin: number | null;
  payMax: number | null;
  commissionPct: number | null;
  commissionMonths: number | null;
  cookieDays: number | null;
  cpmUsd: number | null;
  cpaUsd: number | null;
  capPerPostUsd: number | null;
  budgetTotalUsd: number | null;
  budgetRemainingUsd: number | null;
  minAudience: number | null;
  platforms: Platform[];
  categories: string[];
  summary: string | null;
  requirements: string | null;
  status: "open" | "closed" | "waitlist" | "invite_only" | "unknown";
  reviewState: "auto" | "verified";
  /** Field → source URL + checked date; `conflict` when sources disagree. */
  fieldSources: Record<string, { url: string; at: string; conflict?: boolean }> | null;
  firstSeenAt: string;
  lastCheckedAt: string | null;
  lastChangedAt: string | null;
}

export interface MonthCount { month: string; count: number } // "2026-11"

export interface BrandProfile {
  meta: RmMeta;
  brand: BrandCard & {
    website: string | null;
    description: string | null;
    partnerUrl: string | null;
    contactEmail: string | null;
    parent: BrandRef | null;
    children: BrandRef[];
  };
  /** Public-window rows, newest first, at most 60. Pages render the first 10 in HTML. */
  sponsorships: SponsorshipRow[];
  /** Rows inside the delay window (paid members see them live). */
  freshCount: number;
  /** Spend signals we hold for this brand (shown to Pro+ only; count is public). */
  signalCount: number;
  totals: {
    byPlatform: Partial<Record<Platform, number>>;
    byBand: Partial<Record<AudienceBand, number>>;
    byKind: Partial<Record<SponsorshipKind, number>>;
    byMonth: MonthCount[]; // last 12 months, oldest first
  };
  topCreators: (CreatorRef & { count: number; lastObservedAt: string })[]; // ≤ 12
  promoCodes: number; // how many distinct promo codes seen (codes themselves are in rows)
  programs: ProgramCard[];
  related: BrandCard[]; // same categories, ≤ 8
  /** Index this page only with ≥3 public sponsorships in 12 months or an open program; else noindex,follow. */
  indexable: boolean;
}

export interface CreatorProfile {
  meta: RmMeta;
  creator: CreatorRef & {
    url: string | null;
    author: string | null;
    categories: string[];
    language: string | null;
    sponsorshipsAll: number;
  };
  sponsors: (BrandRef & { count: number; lastObservedAt: string; categories: string[] })[];
  sponsorships: SponsorshipRow[]; // ≤ 40
  freshCount: number;
}

export interface CategorySnapshot {
  meta: RmMeta;
  slug: string;
  stats: { brands: number; sponsorships90d: number; creators90d: number; programsOpen: number };
  brands: BrandCard[]; // ≤ 100, by sponsorships90d
  newBrands: BrandCard[]; // first public sponsorship in the last 60 days, ≤ 12
  smallCreatorBrands: BrandCard[]; // smallCreatorFriendly, ≤ 12
  recent: SponsorshipRow[]; // ≤ 20
  programs: ProgramCard[]; // ≤ 24
}

export interface HomeSnapshot {
  meta: RmMeta;
  stats: {
    brandsTracked: number;
    creatorsTracked: number;
    sponsorshipsTracked: number;
    sponsorships30d: number;
    programsOpen: number;
    newBrands30d: number;
  };
  recent: SponsorshipRow[]; // ≤ 12
  trending: BrandCard[]; // ≤ 10
  newBrands: BrandCard[]; // ≤ 8
  programs: ProgramCard[]; // ≤ 6
  categories: { slug: string; brands: number; sponsorships90d: number }[];
  /** Event kinds counted over the last 30 days (all data, aggregate). */
  events30d: Partial<Record<EventKind, number>>;
}

export interface BrandIndex {
  meta: RmMeta;
  brands: BrandCard[];
}

export interface FeedSnapshot {
  meta: RmMeta;
  items: SponsorshipRow[]; // ≤ 200, newest first
  /** Sponsorships detected inside the delay window (count only). */
  freshCount: number;
}

export interface ProgramIndex {
  meta: RmMeta;
  programs: ProgramCard[];
}

/** Only indexable URLs (creator pages are never indexed: noindex + /remove). */
export interface SitemapIndex {
  meta: RmMeta;
  brands: { slug: string; lastmod: string }[];
  programs: { slug: string; lastmod: string }[];
  categories: { slug: string; lastmod: string }[];
  newSponsorWeeks: string[]; // "2026-w51"
}

/** Brands whose first public sponsorship fell in one ISO week (the /new-sponsors archive). */
export interface NewSponsorsWeek {
  meta: RmMeta;
  week: string; // "2026-w51"
  brands: (BrandCard & { firstSponsorship: SponsorshipRow | null })[];
}

export interface StatsSnapshot {
  meta: RmMeta;
  bySource: { source: string; name: string; sponsorships: number; lastRunAt: string | null }[];
  byPlatform: Partial<Record<Platform, number>>;
  daily: { day: string; sponsorships: number; brandsNew: number }[]; // last 60 days
  medianDetectHours: number | null; // publish → detection, last 30 days
  totals: HomeSnapshot["stats"];
}
