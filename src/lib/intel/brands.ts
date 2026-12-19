/**
 * Candidate → brand. Identity is the registrable domain; extra domains, short links, affiliate merchant keys and
 * names map through brand_aliases. Lookups are batched per feed (two indexed queries, never a table scan).
 *
 * Unknown domains in sponsor positions go to the review queue (domain_candidates) and their sightings are kept in
 * the object store (intel/candidates/<domain>.json, ≤20, at least one per distinct creator). A brand is created automatically only when ≥2 distinct
 * creators carry disclosure-backed sponsorships for the domain (seed-list brands exist from the start). Creating a
 * brand fetches its homepage once for name, logo and categories; the description stays empty (never copied copy).
 */
import { and, eq, inArray, like, or, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getJson, putJson } from "@/lib/readmodel/store";
import { classifyText } from "./classify";
import { normName, nameMatchesDomain, type SponsorCandidate } from "./detect";
import { isInfraDomain, nameFromDomain, registrableDomain } from "./domains";
import type { Fetcher } from "./fetcher";
import { CONFIDENCE } from "./taxonomy";
import { decodeEntities, firstElementText, slugify, stripTags } from "./text";

export interface BrandMini {
  id: number;
  slug: string;
  name: string;
  domain: string;
  categories: string[];
  parentId: number | null;
  hidden: boolean;
  creators90d: number;
}

export interface BrandIndex {
  byDomain: Map<string, BrandMini>;
  byMerchant: Map<string, BrandMini>;
  byName: Map<string, { brand: BrandMini; ambiguous: boolean }>;
}

const brandCols = {
  id: schema.brands.id,
  slug: schema.brands.slug,
  name: schema.brands.name,
  domain: schema.brands.domain,
  categories: schema.brands.categories,
  parentId: schema.brands.parentId,
  hidden: schema.brands.hidden,
  creators90d: schema.brands.creators90d,
};

/** One lookup for every key the candidates carry. */
export async function lookupBrands(cands: SponsorCandidate[]): Promise<BrandIndex> {
  const domains = new Set<string>();
  const merchants = new Set<string>();
  const names = new Set<string>();
  for (const c of cands) {
    if (c.domain) domains.add(c.domain);
    if (c.merchantKey) merchants.add(c.merchantKey.toLowerCase());
    if (!c.domain && c.brandName) names.add(normName(c.brandName));
    if (c.nameHint) names.add(normName(c.nameHint));
  }
  const idx: BrandIndex = { byDomain: new Map(), byMerchant: new Map(), byName: new Map() };
  if (!domains.size && !merchants.size && !names.size) return idx;
  const conds = [];
  if (domains.size) conds.push(and(inArray(schema.brandAliases.kind, ["domain", "shortlink", "promo_host"]), inArray(schema.brandAliases.value, [...domains])));
  if (merchants.size) conds.push(and(eq(schema.brandAliases.kind, "merchant"), inArray(schema.brandAliases.value, [...merchants])));
  if (names.size) conds.push(and(eq(schema.brandAliases.kind, "name"), inArray(schema.brandAliases.value, [...names].filter((n) => n.length >= 2))));
  const aliases = conds.length
    ? await db()
        .select({ brandId: schema.brandAliases.brandId, kind: schema.brandAliases.kind, value: schema.brandAliases.value, ambiguous: schema.brandAliases.ambiguous })
        .from(schema.brandAliases)
        .where(or(...conds))
    : [];
  const ids = [...new Set(aliases.map((a) => a.brandId))];
  const brandRows = await db()
    .select(brandCols)
    .from(schema.brands)
    .where(ids.length && domains.size ? or(inArray(schema.brands.domain, [...domains]), inArray(schema.brands.id, ids)) : ids.length ? inArray(schema.brands.id, ids) : inArray(schema.brands.domain, [...domains]));
  const byId = new Map(brandRows.map((b) => [b.id, b as BrandMini]));
  for (const b of brandRows) idx.byDomain.set(b.domain, b as BrandMini);
  for (const a of aliases) {
    const b = byId.get(a.brandId);
    if (!b) continue;
    if (a.kind === "merchant") idx.byMerchant.set(a.value, b);
    else if (a.kind === "name") idx.byName.set(a.value, { brand: b, ambiguous: a.ambiguous });
    else if (!idx.byDomain.has(a.value)) idx.byDomain.set(a.value, b);
  }
  return idx;
}

export interface MappedCandidate {
  brand: BrandMini;
  cand: SponsorCandidate;
  confidence: number;
}

/**
 * Map one item's candidates to known brands. Adds the known-brand bonuses (+10 known, +10 when the brand sponsors
 * ≥3 creators in 90 days), keeps the best candidate per brand, and returns unknown disclosure-backed domains.
 */
export function mapCandidates(cands: SponsorCandidate[], idx: BrandIndex): { mapped: MappedCandidate[]; unknown: SponsorCandidate[] } {
  const best = new Map<number, MappedCandidate>();
  const unknown: SponsorCandidate[] = [];
  for (const c of cands) {
    let brand: BrandMini | undefined;
    if (c.domain) brand = idx.byDomain.get(c.domain);
    if (!brand && c.merchantKey) brand = idx.byMerchant.get(c.merchantKey.toLowerCase());
    if (!brand && !c.domain && (c.brandName || c.nameHint)) {
      const hit = idx.byName.get(normName(c.brandName ?? c.nameHint ?? ""));
      // Ambiguous names (Notion, Arc, Brilliant…) only next to an explicit disclosure phrase.
      if (hit && (!hit.ambiguous || c.signals.includes("disclosure") || c.signals.includes("title_tag"))) brand = hit.brand;
    }
    if (!brand) {
      if (c.domain && !c.needsResolve && c.disclosed && c.confidence >= CONFIDENCE.feed && !isInfraDomain(c.domain)) unknown.push(c);
      continue;
    }
    let conf = c.confidence + 10;
    if (brand.creators90d >= 3) conf += 10;
    conf = Math.min(100, conf);
    if (conf < CONFIDENCE.feed) continue;
    const prev = best.get(brand.id);
    if (!prev || conf > prev.confidence) {
      const merged = prev ? { ...c, signals: [...new Set([...c.signals, ...prev.cand.signals])].sort(), promoCode: c.promoCode ?? prev.cand.promoCode, linkUrl: c.linkUrl ?? prev.cand.linkUrl } : c;
      best.set(brand.id, { brand, cand: merged, confidence: conf });
    } else {
      prev.cand = { ...prev.cand, signals: [...new Set([...prev.cand.signals, ...c.signals])].sort(), promoCode: prev.cand.promoCode ?? c.promoCode, linkUrl: prev.cand.linkUrl ?? c.linkUrl };
    }
  }
  return { mapped: [...best.values()], unknown };
}

/* ------------------------------------------------------------------ unknown domains */

export interface Sighting {
  creatorId: number;
  platform: string;
  source: string;
  itemExternalId: string;
  itemTitle: string;
  itemUrl: string | null;
  /** Public page to cite when the item has no URL of its own (the show / newsletter page, never an audio file). */
  sourceUrl?: string | null;
  publishedAt: string | null;
  backfill: boolean;
  at: string;
  cand: Pick<SponsorCandidate, "domain" | "brandName" | "kind" | "signals" | "confidence" | "evidence" | "linkUrl" | "promoCode" | "disclosed">;
}

export interface CandidateFile {
  domain: string;
  sightings: Sighting[];
}

export const candidateKey = (domain: string) => `intel/candidates/${domain}.json`;
export const MAX_SIGHTINGS = 20;

/**
 * Merge new sightings into a candidate file's list: dedupe by creator + item, keep the best sighting of every
 * distinct creator first (the promotion rule counts distinct creators, so a prolific creator must not push the
 * second creator out), then fill up to `max` by confidence. Result is ordered by confidence, newest first on ties.
 */
export function mergeSightings(existing: Sighting[], add: Sighting[], max = MAX_SIGHTINGS): Sighting[] {
  const byKey = new Map<string, Sighting>();
  for (const s of [...existing, ...add]) {
    const k = `${s.creatorId}:${s.itemExternalId}`;
    if (!byKey.has(k)) byKey.set(k, s);
  }
  const order = (a: Sighting, b: Sighting) => b.cand.confidence - a.cand.confidence || b.at.localeCompare(a.at);
  const all = [...byKey.values()].sort(order);
  const keep = new Set<Sighting>();
  const creators = new Set<number>();
  for (const s of all) {
    if (keep.size >= max) break;
    if (!creators.has(s.creatorId)) {
      creators.add(s.creatorId);
      keep.add(s);
    }
  }
  for (const s of all) {
    if (keep.size >= max) break;
    keep.add(s);
  }
  return [...keep].sort(order);
}

/** In-process lock per key: concurrent feeds in one run must not read-modify-write the same candidate file. */
const keyLocks = new Map<string, Promise<unknown>>();
async function withKeyLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = keyLocks.get(key) ?? Promise.resolve();
  const run = prev.then(fn, fn);
  const tail = run.catch(() => undefined);
  keyLocks.set(key, tail);
  try {
    return await run;
  } finally {
    if (keyLocks.get(key) === tail) keyLocks.delete(key);
  }
}

/** Store sightings of unknown domains; returns domains that now qualify for automatic promotion. */
export async function recordUnknownDomains(sightings: Sighting[]): Promise<{ qualified: { domain: string; file: CandidateFile }[]; recorded: number }> {
  const byDomain = new Map<string, Sighting[]>();
  for (const s of sightings) if (s.cand.domain) byDomain.set(s.cand.domain, [...(byDomain.get(s.cand.domain) ?? []), s]);
  if (!byDomain.size) return { qualified: [], recorded: 0 };
  const existing = await db()
    .select({ domain: schema.domainCandidates.domain, status: schema.domainCandidates.status })
    .from(schema.domainCandidates)
    .where(inArray(schema.domainCandidates.domain, [...byDomain.keys()]));
  const status = new Map(existing.map((e) => [e.domain, e.status]));
  const qualified: { domain: string; file: CandidateFile }[] = [];
  const upserts: (typeof schema.domainCandidates.$inferInsert)[] = [];
  for (const [domain, list] of byDomain) {
    const st = status.get(domain);
    if (st === "rejected" || st === "infra" || st === "promoted") continue;
    const file = await withKeyLock(candidateKey(domain), async () => {
      const f0 = (await getJson<CandidateFile>(candidateKey(domain), { noCache: true })) ?? { domain, sightings: [] };
      const merged: CandidateFile = { domain, sightings: mergeSightings(f0.sightings, list) };
      await putJson(candidateKey(domain), merged);
      return merged;
    });
    const creators = new Set(file.sightings.map((s) => s.creatorId));
    const disclosedCreators = new Set(file.sightings.filter((s) => s.cand.disclosed && s.cand.confidence >= CONFIDENCE.feed).map((s) => s.creatorId));
    const best = file.sightings[0];
    upserts.push({ domain, seen: file.sightings.length, creators: creators.size, sampleEvidence: best?.cand.evidence?.slice(0, 280) ?? null, siteName: best?.cand.brandName ?? null });
    if (disclosedCreators.size >= 2) qualified.push({ domain, file });
  }
  if (upserts.length) {
    await db()
      .insert(schema.domainCandidates)
      .values(upserts)
      .onConflictDoUpdate({
        target: schema.domainCandidates.domain,
        set: {
          seen: sql`greatest(excluded.seen, ${schema.domainCandidates.seen})`,
          creators: sql`greatest(excluded.creators, ${schema.domainCandidates.creators})`,
          sampleEvidence: sql`excluded.sample_evidence`,
          siteName: sql`coalesce(${schema.domainCandidates.siteName}, excluded.site_name)`,
          lastSeenAt: sql`now()`,
        },
      });
  }
  return { qualified, recorded: upserts.length };
}

/* ------------------------------------------------------------------ brand creation */

const PARKED = /\b(?:domain\s+(?:is\s+)?for\s+sale|buy\s+this\s+domain|this\s+domain\s+(?:may\s+be|is)\s+for\s+sale|parked\s+(?:free|domain)|hugedomains|sedo\s+domain|dan\.com|afternic|domain\s+parking)\b/i;
/** Common words that are also brand names: matched only next to a disclosure phrase. */
const COMMON_WORDS = new Set(["notion", "arc", "brilliant", "function", "shop", "fin", "factor", "lingo", "ground", "mercury", "ramp", "rippling", "linear", "framer", "loom", "copilot", "monarch", "rocket", "honey", "blue", "apple", "square", "public", "found", "simple", "chime", "current", "wise", "revolut", "magic", "spark", "raycast", "warp", "zed", "cursor", "replit", "retool", "vanta", "drata", "delve", "graphite", "coder", "attio", "clay", "granola", "lovable", "bolt", "gamma", "beehiiv", "kit", "ahrefs", "viator", "airalo", "saily", "aura", "incogni", "athletic", "greens", "element", "liquid", "nature", "made", "true", "better", "helix", "purple", "casper", "away", "rhone", "vuori", "huel", "magic spoon", "trade", "seed", "momentous", "eight", "oura", "whoop", "calm", "headspace", "noom", "hims", "hers", "ro", "keeps", "manscaped", "dollar", "harry", "quince", "cozy", "earth", "boll", "parachute", "brooklinen", "branch", "fully", "navy"]);

export function isAmbiguousName(name: string): boolean {
  const n = name.toLowerCase().trim();
  return n.length <= 3 || COMMON_WORDS.has(n);
}

export interface HomepageFacts {
  name: string | null;
  siteName: string | null;
  title: string | null;
  descriptionForClassification: string | null;
  logoUrl: string | null;
  finalUrl: string;
  parked: boolean;
}

/** Facts from a homepage (pure). The description is used only to pick categories; it is never stored. */
export function homepageFacts(html: string, url: string, domain: string): HomepageFacts {
  const head = html.slice(0, 200_000);
  // Bounded quantifiers: homepage HTML is untrusted, an unclosed tag must not make the scan quadratic.
  const meta = (prop: string): string | null => {
    const re = new RegExp(`<meta[^>]{1,2000}?(?:property|name)\\s*=\\s*["']${prop}["'][^>]{0,2000}>`, "i");
    const tag = re.exec(head)?.[0];
    const c = tag ? /content\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag) : null;
    return c ? decodeEntities(c[1] ?? c[2] ?? "").trim() || null : null;
  };
  const title = stripTags(firstElementText(head, "title") ?? "").slice(0, 200) || null;
  const siteName = meta("og:site_name");
  const desc = meta("description") ?? meta("og:description");
  let logoUrl: string | null = null;
  for (const rel of ["apple-touch-icon", "apple-touch-icon-precomposed", "icon", "shortcut icon"]) {
    const re = new RegExp(`<link[^>]{1,2000}?rel\\s*=\\s*["']${rel}["'][^>]{0,2000}>`, "i");
    const tag = re.exec(head)?.[0];
    const href = tag ? /href\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag) : null;
    if (href) {
      try {
        const u = new URL(decodeEntities(href[1] ?? href[2] ?? ""), url);
        if (u.protocol === "https:") {
          logoUrl = u.toString();
          break;
        }
      } catch {
        /* ignore */
      }
    }
  }
  const parked = PARKED.test(`${title ?? ""} ${desc ?? ""} ${head.slice(0, 5000)}`);
  // Name: og:site_name when it refers to the domain, else the title segment that does, else nothing.
  let name: string | null = null;
  if (siteName && siteName.length <= 40 && nameMatchesDomain(siteName, domain)) name = siteName;
  if (!name && title) {
    for (const seg of title.split(/\s+[|–—\-:·•]\s+|\s*\|\s*/)) {
      const s = seg.trim();
      if (s.length >= 2 && s.length <= 40 && nameMatchesDomain(s, domain)) {
        name = s;
        break;
      }
    }
  }
  return { name, siteName, title, descriptionForClassification: desc, logoUrl, finalUrl: url, parked };
}

export async function uniqueBrandSlug(name: string, domain: string): Promise<string> {
  const base = slugify(name) || slugify(domain.split(".")[0] ?? domain) || "brand";
  const taken = new Set(
    (await db().select({ slug: schema.brands.slug }).from(schema.brands).where(or(eq(schema.brands.slug, base), like(schema.brands.slug, `${base}-%`)))).map((r) => r.slug),
  );
  if (!taken.has(base)) return base;
  const withTld = slugify(domain);
  if (!taken.has(withTld)) return withTld;
  for (let i = 2; i < 1000; i++) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
  return `${base}-${Date.now()}`;
}

/**
 * Create a brand for a domain (or return the existing one). Fetches the homepage once; a parked domain is rejected
 * in the review queue instead.
 */
export async function createBrandFromDomain(domain: string, f: Fetcher, hint?: string | null): Promise<BrandMini | null> {
  const d = registrableDomain(domain);
  if (!d || isInfraDomain(d)) return null;
  const existing = await db().select(brandCols).from(schema.brands).where(eq(schema.brands.domain, d)).limit(1);
  if (existing[0]) return existing[0] as BrandMini;
  const res = await f.fetch(`https://${d}/`, { accept: "text/html", maxBytes: 1024 * 1024, timeoutMs: 15_000, retries: 1 });
  let facts: HomepageFacts | null = null;
  if (res.ok && res.text) facts = homepageFacts(res.text, res.finalUrl, d);
  if (facts?.parked) {
    await db().update(schema.domainCandidates).set({ status: "rejected" }).where(eq(schema.domainCandidates.domain, d));
    return null;
  }
  const name = facts?.name ?? (hint && nameMatchesDomain(hint, d) ? hint : null) ?? nameFromDomain(d);
  const categories = classifyText(`${facts?.title ?? ""} ${facts?.siteName ?? ""} ${facts?.descriptionForClassification ?? ""}`);
  const slug = await uniqueBrandSlug(name, d);
  const inserted = await db()
    .insert(schema.brands)
    .values({ slug, name: name.slice(0, 80), domain: d, website: facts?.finalUrl ?? `https://${d}/`, logoUrl: facts?.logoUrl ?? null, categories: categories.length ? categories : ["other"] })
    .onConflictDoNothing()
    .returning(brandCols);
  const brand = (inserted[0] ?? (await db().select(brandCols).from(schema.brands).where(eq(schema.brands.domain, d)).limit(1))[0]) as BrandMini | undefined;
  if (!brand) return null;
  await db()
    .insert(schema.brandAliases)
    .values([
      { brandId: brand.id, kind: "domain", value: d, source: "pipeline" },
      { brandId: brand.id, kind: "name", value: normName(brand.name), ambiguous: isAmbiguousName(brand.name), source: "pipeline" },
    ])
    .onConflictDoNothing();
  await db()
    .insert(schema.domainCandidates)
    .values({ domain: d, status: "promoted", siteName: brand.name })
    .onConflictDoUpdate({ target: schema.domainCandidates.domain, set: { status: "promoted", siteName: brand.name } });
  return brand;
}
