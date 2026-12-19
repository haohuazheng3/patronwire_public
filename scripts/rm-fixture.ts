/**
 * LOCAL DEMO DATA ONLY. Writes a clearly fake read model ("Example Brand 1", example.com links, "fixture" evidence)
 * to .data/store/ (gitignored) — the local fallback of lib/readmodel/store.ts when STORE_URL is not set — so public
 * pages can be checked visually without the ingest pipeline. Never run against a real store: it refuses when
 * STORE_URL is set. Nothing here is real data and none of it ships.
 *
 *   npx tsx scripts/rm-fixture.ts          write the demo read model
 *   npx tsx scripts/rm-fixture.ts --clear  delete .data/store/rm/ again
 */
import { promises as fs } from "node:fs";
import { dirname, join } from "node:path";
import {
  RM_PREFIX,
  PUBLIC_DELAY_DAYS,
  rmKey,
  type BrandCard,
  type BrandIndex,
  type BrandProfile,
  type CategorySnapshot,
  type CreatorProfile,
  type CreatorRef,
  type FeedSnapshot,
  type HomeSnapshot,
  type NewSponsorsWeek,
  type ProgramCard,
  type ProgramIndex,
  type RmMeta,
  type SitemapIndex,
  type SponsorshipRow,
  type StatsSnapshot,
} from "../src/lib/readmodel/types";
import { CATEGORIES, type AudienceBand, type Platform, type SponsorshipKind } from "../src/lib/intel/taxonomy";

const DIR = join(process.cwd(), ".data", "store");
const DAY = 86_400_000;

if (process.env.STORE_URL) {
  console.error("STORE_URL is set: refusing to write demo data anywhere but the local .data/store fallback.");
  process.exit(1);
}

// Deterministic PRNG so every run produces the same demo set.
let seed = 42;
function rnd(): number {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return seed / 4294967296;
}
const pick = <T,>(a: readonly T[]): T => a[Math.floor(rnd() * a.length)];
const int = (lo: number, hi: number) => lo + Math.floor(rnd() * (hi - lo + 1));

async function put(key: string, value: unknown) {
  const p = join(DIR, key);
  await fs.mkdir(dirname(p), { recursive: true });
  await fs.writeFile(p, JSON.stringify(value));
}

function isoWeek(d: Date): string {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const year = t.getUTCFullYear();
  const week = Math.ceil(((t.getTime() - Date.UTC(year, 0, 1)) / DAY + 1) / 7);
  return `${year}-w${String(week).padStart(2, "0")}`;
}

async function main() {
  if (process.argv.includes("--clear")) {
    await fs.rm(join(DIR, RM_PREFIX), { recursive: true, force: true });
    console.log("Removed", join(DIR, RM_PREFIX));
    return;
  }
  const now = Date.now();
  const meta: RmMeta = { generatedAt: new Date(now).toISOString(), publicBefore: new Date(now - PUBLIC_DELAY_DAYS * DAY).toISOString() };
  const cats = CATEGORIES.filter((c) => c.slug !== "other").map((c) => c.slug);
  const bands: AudienceBand[] = ["nano", "micro", "micro", "mid", "macro", "unknown"];
  const kinds: SponsorshipKind[] = ["paid", "paid", "paid", "affiliate", "program", "gifted"];

  // creators
  const creators: CreatorRef[] = [];
  for (let i = 1; i <= 36; i++) {
    const platform: Platform = i % 3 === 0 ? "newsletter" : "podcast";
    creators.push({ slug: `example-${platform === "podcast" ? "show" : "letter"}-${i}`, title: `Example ${platform === "podcast" ? "Show" : "Letter"} ${i}`, platform, audienceBand: pick(bands), imageUrl: null });
  }

  // brands
  const brandCards: BrandCard[] = [];
  for (let i = 1; i <= 42; i++) {
    const c1 = pick(cats);
    const c2 = rnd() > 0.6 ? pick(cats) : null;
    const s90 = i <= 30 ? int(1, 28) : 0;
    const firstSeen = now - int(10, 400) * DAY;
    brandCards.push({
      slug: `example-brand-${i}`,
      name: `Example Brand ${i}`,
      domain: `example-brand-${i}.example`,
      logoUrl: null,
      categories: c2 && c2 !== c1 ? [c1, c2] : [c1],
      momentum: s90 === 0 ? "dormant" : firstSeen > now - 30 * DAY ? "new" : rnd() > 0.3 ? "active" : "cooling",
      sponsorships30d: Math.floor(s90 / 3),
      sponsorships90d: s90,
      sponsorshipsAll: s90 + int(0, 60),
      creators90d: Math.max(0, Math.min(s90, int(1, 14))),
      platforms: rnd() > 0.5 ? ["podcast", "newsletter"] : ["podcast"],
      smallCreatorFriendly: rnd() > 0.55,
      hasOpenProgram: false,
      firstSeenAt: new Date(firstSeen).toISOString(),
      lastSeenAt: s90 > 0 ? new Date(now - int(PUBLIC_DELAY_DAYS, 40) * DAY).toISOString() : new Date(now - int(100, 300) * DAY).toISOString(),
    });
  }

  // sponsorship rows (public window only)
  let id = 1000;
  const rowsByBrand = new Map<string, SponsorshipRow[]>();
  const allRows: SponsorshipRow[] = [];
  for (const b of brandCards) {
    const n = b.sponsorships90d === 0 ? int(0, 3) : Math.min(60, b.sponsorshipsAll);
    const rows: SponsorshipRow[] = [];
    for (let k = 0; k < n; k++) {
      const c = pick(creators);
      const observed = now - int(PUBLIC_DELAY_DAYS, 360) * DAY - int(0, 86_000) * 1000;
      const code = rnd() > 0.6 ? `DEMO${int(10, 99)}` : null;
      rows.push({
        id: id++,
        brand: { slug: b.slug, name: b.name, domain: b.domain },
        creator: c,
        kind: pick(kinds),
        confidence: int(66, 98),
        signals: code ? ["disclosure", "promo_code"] : ["disclosure", "link"],
        evidence: `Fixture evidence: "This episode is brought to you by ${b.name}" — demo data for local previews, not a real sponsorship.`,
        evidenceUrl: `https://example.com/fixture/${c.slug}/${k}`,
        contentTitle: `Example episode ${int(1, 300)} — demo title`,
        contentUrl: `https://example.com/fixture/${c.slug}/${k}`,
        promoCode: code,
        observedAt: new Date(observed).toISOString(),
        detectedAt: new Date(observed + int(1, 30) * 3600_000).toISOString(),
      });
    }
    rows.sort((a, z) => (a.observedAt < z.observedAt ? 1 : -1));
    rowsByBrand.set(b.slug, rows);
    allRows.push(...rows);
  }
  allRows.sort((a, z) => (a.observedAt < z.observedAt ? 1 : -1));

  // programs
  const payModels: ProgramCard["payModel"][] = ["cpm", "rev_share", "flat_fee", "product_only", "cpa", "hybrid", "unknown"];
  const kindFor: Record<string, ProgramCard["kind"]> = { cpm: "cpm_campaign", rev_share: "affiliate", flat_fee: "creator_paid", product_only: "credits_only", cpa: "affiliate", hybrid: "creator_paid", unknown: "ambassador" };
  const programs: ProgramCard[] = [];
  for (let i = 1; i <= 14; i++) {
    const b = brandCards[i * 2];
    b.hasOpenProgram = true;
    const pm = payModels[i % payModels.length];
    const at = new Date(now - int(1, 20) * DAY).toISOString();
    programs.push({
      slug: `example-brand-${i * 2 + 1}-program`,
      brand: { slug: b.slug, name: b.name, domain: b.domain },
      title: `${b.name} ${pm === "cpm" ? "Clipping Campaign" : pm === "rev_share" || pm === "cpa" ? "Affiliate Program" : pm === "product_only" ? "Creator Credits" : "Creator Program"}`,
      url: `https://example.com/fixture/program-${i}`,
      applyUrl: `https://example.com/fixture/program-${i}/apply`,
      kind: kindFor[pm],
      platformHost: "in_house",
      payModel: pm,
      payMin: pm === "flat_fee" || pm === "hybrid" ? 250 : null,
      payMax: pm === "flat_fee" ? 1500 : null,
      commissionPct: pm === "rev_share" ? 30 : null,
      commissionMonths: pm === "rev_share" ? 12 : null,
      cookieDays: pm === "rev_share" || pm === "cpa" ? 60 : null,
      cpmUsd: pm === "cpm" ? 1.5 : null,
      cpaUsd: pm === "cpa" ? 40 : null,
      capPerPostUsd: pm === "cpm" ? 500 : null,
      budgetTotalUsd: pm === "cpm" ? 20000 : null,
      budgetRemainingUsd: pm === "cpm" ? 6400 : null,
      minAudience: rnd() > 0.5 ? 1000 : null,
      platforms: ["youtube", "tiktok", "podcast"].slice(0, int(1, 3)) as Platform[],
      categories: b.categories,
      summary: "Demo program for local previews. Not a real program.",
      requirements: "Fixture requirement text.",
      status: i % 5 === 0 ? "closed" : i % 7 === 0 ? "waitlist" : "open",
      reviewState: i % 2 === 0 ? "verified" : "auto",
      fieldSources: { payModel: { url: `https://example.com/fixture/program-${i}`, at }, commissionPct: { url: `https://example.com/fixture/program-${i}`, at, conflict: i === 3 } },
      firstSeenAt: new Date(now - int(20, 200) * DAY).toISOString(),
      lastCheckedAt: at,
      lastChangedAt: i % 3 === 0 ? at : null,
    });
  }

  const brandIndex: BrandIndex = { meta, brands: brandCards };
  await put(rmKey.brands(), brandIndex);

  // brand profiles
  for (const b of brandCards) {
    const rows = rowsByBrand.get(b.slug) ?? [];
    const byMonth = Array.from({ length: 12 }, (_, i) => {
      const d = new Date(now);
      d.setUTCDate(1);
      d.setUTCMonth(d.getUTCMonth() - (11 - i));
      const key = d.toISOString().slice(0, 7);
      return { month: key, count: rows.filter((r) => r.observedAt.startsWith(key)).length };
    });
    const count = <K extends string>(f: (r: SponsorshipRow) => K) => rows.reduce<Partial<Record<K, number>>>((acc, r) => ({ ...acc, [f(r)]: (acc[f(r)] ?? 0) + 1 }), {});
    const top = new Map<string, { c: CreatorRef; n: number; last: string }>();
    for (const r of rows) {
      const t = top.get(r.creator.slug) ?? { c: r.creator, n: 0, last: r.observedAt };
      t.n++;
      top.set(r.creator.slug, t);
    }
    const profile: BrandProfile = {
      meta,
      brand: { ...b, website: `https://${b.domain}`, description: "Demo brand for local previews. Not a real company.", partnerUrl: rnd() > 0.4 ? `https://example.com/fixture/${b.slug}/creators` : null, contactEmail: rnd() > 0.5 ? `partnerships@${b.domain}` : null, parent: null, children: [] },
      sponsorships: rows.slice(0, 60),
      freshCount: b.sponsorships90d > 0 ? int(0, 4) : 0,
      signalCount: int(0, 3),
      totals: { byPlatform: count((r) => r.creator.platform), byBand: count((r) => r.creator.audienceBand), byKind: count((r) => r.kind), byMonth },
      topCreators: [...top.values()].sort((a, z) => z.n - a.n).slice(0, 12).map((t) => ({ ...t.c, count: t.n, lastObservedAt: t.last })),
      promoCodes: new Set(rows.map((r) => r.promoCode).filter(Boolean)).size,
      programs: programs.filter((p) => p.brand.slug === b.slug),
      related: brandCards.filter((x) => x.slug !== b.slug && x.categories.some((c) => b.categories.includes(c))).slice(0, 8),
      indexable: rows.length >= 3 || b.hasOpenProgram,
    };
    await put(rmKey.brand(b.slug), profile);
  }

  // creators
  for (const c of creators) {
    const rows = allRows.filter((r) => r.creator.slug === c.slug);
    const sponsors = new Map<string, { b: BrandCard; n: number; last: string }>();
    for (const r of rows) {
      const b = brandCards.find((x) => x.slug === r.brand.slug)!;
      const s = sponsors.get(b.slug) ?? { b, n: 0, last: r.observedAt };
      s.n++;
      sponsors.set(b.slug, s);
    }
    const profile: CreatorProfile = {
      meta,
      creator: { ...c, url: `https://example.com/fixture/${c.slug}`, author: "Demo Author", categories: [pick(cats)], language: "en", sponsorshipsAll: rows.length },
      sponsors: [...sponsors.values()].map((s) => ({ slug: s.b.slug, name: s.b.name, domain: s.b.domain, count: s.n, lastObservedAt: s.last, categories: s.b.categories })).sort((a, z) => z.count - a.count),
      sponsorships: rows.slice(0, 40),
      freshCount: int(0, 2),
    };
    await put(rmKey.creator(c.slug), profile);
  }

  // categories (+ platform categories)
  for (const slug of cats) {
    const inCat = brandCards.filter((b) => b.categories.includes(slug)).sort((a, z) => z.sponsorships90d - a.sponsorships90d);
    const mk = (platform?: Platform): CategorySnapshot => {
      const brands = platform ? inCat.filter((b) => b.platforms.includes(platform)) : inCat;
      const recent = allRows.filter((r) => brands.some((b) => b.slug === r.brand.slug) && (!platform || r.creator.platform === platform)).slice(0, 20);
      return {
        meta,
        slug,
        stats: { brands: brands.length, sponsorships90d: brands.reduce((s, b) => s + b.sponsorships90d, 0), creators90d: brands.reduce((s, b) => s + b.creators90d, 0), programsOpen: programs.filter((p) => p.categories.includes(slug) && p.status === "open").length },
        brands: brands.slice(0, 100),
        newBrands: brands.filter((b) => b.momentum === "new").slice(0, 12),
        smallCreatorBrands: brands.filter((b) => b.smallCreatorFriendly).slice(0, 12),
        recent,
        programs: programs.filter((p) => p.categories.includes(slug)).slice(0, 24),
      };
    };
    await put(rmKey.category(slug), mk());
    await put(rmKey.platformCategory("podcast", slug), mk("podcast"));
    await put(rmKey.platformCategory("newsletter", slug), mk("newsletter"));
  }

  // feed
  const feed: FeedSnapshot = { meta, items: allRows.slice(0, 200), freshCount: 23 };
  await put(rmKey.feed(), feed);

  // programs
  const pIndex: ProgramIndex = { meta, programs };
  await put(rmKey.programs(), pIndex);

  // new sponsors weeks
  const weeks: string[] = [];
  for (let w = 1; w <= 4; w++) {
    const key = isoWeek(new Date(now - (PUBLIC_DELAY_DAYS + (w - 1) * 7) * DAY));
    weeks.push(key);
    const brands = brandCards.slice(w * 3, w * 3 + 4).map((b) => ({ ...b, firstSponsorship: rowsByBrand.get(b.slug)?.at(-1) ?? null }));
    const snap: NewSponsorsWeek = { meta, week: key, brands };
    await put(rmKey.newSponsorsWeek(key), snap);
  }

  // home
  const home: HomeSnapshot = {
    meta,
    stats: { brandsTracked: brandCards.length, creatorsTracked: creators.length, sponsorshipsTracked: allRows.length, sponsorships30d: 117, programsOpen: programs.filter((p) => p.status === "open").length, newBrands30d: brandCards.filter((b) => b.momentum === "new").length },
    recent: allRows.slice(0, 12),
    trending: [...brandCards].sort((a, z) => z.sponsorships30d - a.sponsorships30d).slice(0, 10),
    newBrands: brandCards.filter((b) => b.momentum === "new").slice(0, 8),
    programs: programs.filter((p) => p.status === "open").slice(0, 6),
    categories: cats.map((slug) => ({ slug, brands: brandCards.filter((b) => b.categories.includes(slug)).length, sponsorships90d: brandCards.filter((b) => b.categories.includes(slug)).reduce((s, b) => s + b.sponsorships90d, 0) })),
    events30d: { sponsorship: 117, brand_new: 6, program_opened: 3, small_creator: 21 },
  };
  await put(rmKey.home(), home);

  // stats
  const stats: StatsSnapshot = {
    meta,
    bySource: [
      { source: "podcast_rss", name: "Podcast RSS show notes", sponsorships: 600, lastRunAt: meta.generatedAt },
      { source: "newsletter_rss", name: "Newsletter archives (RSS)", sponsorships: 240, lastRunAt: meta.generatedAt },
      { source: "program_page", name: "Brand creator-program pages", sponsorships: 0, lastRunAt: meta.generatedAt },
    ],
    byPlatform: { podcast: 600, newsletter: 240 },
    daily: Array.from({ length: 60 }, (_, i) => ({ day: new Date(now - (59 - i) * DAY).toISOString().slice(0, 10), sponsorships: int(0, 12), brandsNew: int(0, 2) })),
    medianDetectHours: 5.5,
    totals: home.stats,
  };
  await put(rmKey.stats(), stats);

  // sitemap
  const sm: SitemapIndex = {
    meta,
    brands: brandCards.filter((b) => (rowsByBrand.get(b.slug)?.length ?? 0) >= 3 || b.hasOpenProgram).map((b) => ({ slug: b.slug, lastmod: b.lastSeenAt ?? meta.generatedAt })),
    programs: programs.map((p) => ({ slug: p.slug, lastmod: p.lastCheckedAt ?? p.firstSeenAt })),
    categories: cats.map((slug) => ({ slug, lastmod: meta.generatedAt })),
    newSponsorWeeks: weeks,
  };
  await put(rmKey.sitemap(), sm);

  console.log(`Demo read model written to ${join(DIR, RM_PREFIX)} (${brandCards.length} brands, ${creators.length} creators, ${allRows.length} rows). FAKE DATA — local previews only.`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
