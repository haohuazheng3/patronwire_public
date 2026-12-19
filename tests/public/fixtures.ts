/**
 * Factories for read-model shapes used by the public-site tests. Values are obviously synthetic ("Example …",
 * *.example domains): they exercise the helpers' logic, they are not brand data.
 */
import type { BrandCard, BrandProfile, CategorySnapshot, ProgramCard, SponsorshipRow } from "@/lib/readmodel/types";

export function brand(over: Partial<BrandCard> = {}): BrandCard {
  return {
    slug: "example-brand",
    name: "Example Brand",
    domain: "example-brand.example",
    logoUrl: null,
    categories: ["ai-tools"],
    momentum: "active",
    sponsorships30d: 2,
    sponsorships90d: 5,
    sponsorshipsAll: 9,
    creators90d: 3,
    platforms: ["podcast"],
    smallCreatorFriendly: false,
    hasOpenProgram: false,
    firstSeenAt: "2026-01-10T00:00:00.000Z",
    lastSeenAt: "2026-12-01T00:00:00.000Z",
    ...over,
  };
}

export function program(over: Partial<ProgramCard> = {}): ProgramCard {
  return {
    slug: "example-program",
    brand: { slug: "example-brand", name: "Example Brand", domain: "example-brand.example" },
    title: "Example Creator Program",
    url: "https://example-brand.example/creators",
    applyUrl: null,
    kind: "creator_paid",
    platformHost: "in_house",
    payModel: "flat_fee",
    payMin: null,
    payMax: null,
    commissionPct: null,
    commissionMonths: null,
    cookieDays: null,
    cpmUsd: null,
    cpaUsd: null,
    capPerPostUsd: null,
    budgetTotalUsd: null,
    budgetRemainingUsd: null,
    minAudience: null,
    platforms: [],
    categories: ["ai-tools"],
    summary: null,
    requirements: null,
    status: "open",
    reviewState: "auto",
    fieldSources: null,
    firstSeenAt: "2026-06-01T00:00:00.000Z",
    lastCheckedAt: null,
    lastChangedAt: null,
    ...over,
  };
}

let nextId = 1;
export function row(over: Partial<SponsorshipRow> = {}): SponsorshipRow {
  return {
    id: nextId++,
    brand: { slug: "example-brand", name: "Example Brand", domain: "example-brand.example" },
    creator: { slug: "example-show", title: "Example Show", platform: "podcast", audienceBand: "micro", imageUrl: null },
    kind: "paid",
    confidence: 80,
    signals: ["sponsored_by"],
    evidence: "This episode is brought to you by Example Brand.",
    evidenceUrl: "https://example-show.example/ep/1",
    contentTitle: "Episode 1",
    contentUrl: "https://example-show.example/ep/1",
    promoCode: null,
    observedAt: "2026-12-01T00:00:00.000Z",
    detectedAt: "2026-12-01T01:00:00.000Z",
    ...over,
  };
}

export function profile(over: Partial<BrandProfile> = {}, brandOver: Partial<BrandProfile["brand"]> = {}): BrandProfile {
  return {
    meta: { generatedAt: "2026-12-19T00:00:00.000Z", publicBefore: "2026-12-12T00:00:00.000Z" },
    brand: {
      ...brand(),
      website: "https://example-brand.example",
      description: null,
      partnerUrl: null,
      contactEmail: null,
      parent: null,
      children: [],
      ...brandOver,
    },
    sponsorships: [],
    freshCount: 0,
    signalCount: 0,
    totals: { byPlatform: {}, byBand: {}, byKind: {}, byMonth: [] },
    topCreators: [],
    promoCodes: 0,
    programs: [],
    related: [],
    indexable: true,
    ...over,
  } as BrandProfile;
}

export function categorySnap(over: Partial<CategorySnapshot> = {}): CategorySnapshot {
  return {
    meta: { generatedAt: "2026-12-19T00:00:00.000Z", publicBefore: "2026-12-12T00:00:00.000Z" },
    slug: "ai-tools",
    stats: { brands: 0, sponsorships90d: 0, creators90d: 0, programsOpen: 0 },
    brands: [],
    newBrands: [],
    smallCreatorBrands: [],
    recent: [],
    programs: [],
    ...over,
  } as CategorySnapshot;
}
