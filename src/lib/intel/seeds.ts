/**
 * Seed files (data/seeds/*.json): types, validation and the pure planning step used by scripts/seed.ts.
 * Validation runs in tests too (tests/intel/seeds.test.ts), so a broken seed fails CI before anyone loads it.
 * Nothing here touches the database.
 */
import brandsSeed from "../../../data/seeds/brands.json";
import programsSeed from "../../../data/seeds/programs.json";
import newslettersSeed from "../../../data/seeds/newsletters.json";
import podcastSeed from "../../../data/seeds/podcast-discovery.json";
import sourcesSeed from "../../../data/seeds/sources.json";
import { CATEGORY_BY_SLUG } from "./taxonomy";
import { normName } from "./detect";
import { isAmbiguousName } from "./brands";
import { registrableDomain } from "./domains";
import { slugify } from "./text";

export interface SeedSource {
  key: string;
  name: string;
  tosUrl: string | null;
  tosStatus: "allowed" | "ambiguous" | "rss_only" | "prohibited";
  enabled: boolean;
  retentionDays: number | null;
  notes: string | null;
}

export interface SeedBrand {
  name: string;
  domain: string;
  website: string | null;
  categories: string[];
  aliases: { kind: "domain" | "name" | "shortlink" | "merchant" | "promo_host"; value: string }[];
  parent: string | null;
  verified: { at: string; url: string; status: number; finalUrl: string; note?: string };
  observed?: { feeds: number; sample: string[] };
}

export interface SeedProgram {
  brandDomain: string;
  title: string;
  slug: string;
  url: string;
  kind: string;
  platformHost: string;
  payModel: string;
  payMin: number | null;
  payMax: number | null;
  commissionPct: number | null;
  commissionMonths: number | null;
  cookieDays: number | null;
  cpmUsd: number | null;
  cpaUsd: number | null;
  capPerPostUsd: number | null;
  minAudience: number | null;
  status: string;
  applyUrl: string | null;
  platforms: string[];
  categories: string[];
  contactEmail: string | null;
  reviewState: "auto" | "verified" | "pending";
  confidence: number;
  contentHash: string | null;
  fieldSources: Record<string, { url: string; at: string }>;
  evidence: Record<string, string>;
  verified: { at: string; requestedUrl: string; status: number; finalUrl: string };
}

export interface SeedNewsletter {
  title: string;
  feedUrl: string;
  url: string | null;
  platform: "newsletter" | "blog";
  categories: string[];
  checked?: string;
}

export interface SeedPodcast {
  title: string;
  feedUrl: string;
  appleId?: string;
  url?: string;
  categories?: string[];
}

export interface Seeds {
  sources: SeedSource[];
  brands: SeedBrand[];
  programs: SeedProgram[];
  newsletters: SeedNewsletter[];
  podcasts: SeedPodcast[];
  verifiedAt: Record<string, string>;
}

export function loadSeeds(): Seeds {
  const b = brandsSeed as unknown as { verifiedAt: string; brands: SeedBrand[] };
  const p = programsSeed as unknown as { verifiedAt: string; programs: SeedProgram[] };
  const n = newslettersSeed as unknown as { verifiedAt: string; newsletters: SeedNewsletter[] };
  const d = podcastSeed as unknown as { verifiedAt: string; feeds: SeedPodcast[] };
  const s = sourcesSeed as unknown as { verifiedAt: string; sources: SeedSource[] };
  return {
    sources: s.sources,
    brands: b.brands,
    programs: p.programs,
    newsletters: n.newsletters,
    podcasts: d.feeds,
    verifiedAt: { sources: s.verifiedAt, brands: b.verifiedAt, programs: p.verifiedAt, newsletters: n.verifiedAt, podcasts: d.verifiedAt },
  };
}

const SOURCE_KEYS = new Set(["podcast_rss", "newsletter_rss", "program_page", "dub", "content_rewards", "ats", "youtube_api", "user_report", "curated"]);
const PROGRAM_KINDS = new Set(["affiliate", "creator_paid", "cpm_campaign", "ambassador", "ugc", "credits_only"]);
const PAY_MODELS = new Set(["flat_fee", "cpm", "rev_share", "cpa", "cpl", "product_only", "hybrid", "unknown"]);
const STATUSES = new Set(["open", "closed", "waitlist", "invite_only", "unknown"]);
const HOSTS = new Set(["in_house", "dub", "content_rewards", "partnerstack", "impact", "google_form", "typeform", "other"]);
const ROLE_EMAIL = /^(?:partnerships?|partners|creators?|affiliates?|influencers?|ambassadors?|collabs?|sponsorships?|marketing)@/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Every problem found in the seed files (empty = valid). */
export function validateSeeds(s: Seeds): string[] {
  const errs: string[] = [];
  for (const [k, v] of Object.entries(s.verifiedAt)) if (!DATE.test(v ?? "")) errs.push(`${k}: verifiedAt missing`);

  for (const src of s.sources) {
    if (!SOURCE_KEYS.has(src.key)) errs.push(`source ${src.key}: unknown key`);
    if (!["allowed", "ambiguous", "rss_only", "prohibited"].includes(src.tosStatus)) errs.push(`source ${src.key}: bad tosStatus`);
    if (src.tosStatus === "prohibited" && src.enabled) errs.push(`source ${src.key}: prohibited but enabled`);
  }

  const domains = new Map<string, SeedBrand>();
  const aliasOwner = new Map<string, string>();
  for (const b of s.brands) {
    if (!b.name?.trim()) errs.push(`brand ${b.domain}: no name`);
    if (b.domain !== b.domain.toLowerCase() || registrableDomain(b.domain) !== b.domain) errs.push(`brand ${b.domain}: domain must be a lower-case eTLD+1`);
    if (domains.has(b.domain)) errs.push(`brand ${b.domain}: duplicate`);
    domains.set(b.domain, b);
    if (!b.categories.length) errs.push(`brand ${b.domain}: no categories`);
    for (const c of b.categories) if (!CATEGORY_BY_SLUG[c]) errs.push(`brand ${b.domain}: unknown category ${c}`);
    if (!DATE.test(b.verified?.at ?? "") || !b.verified.url) errs.push(`brand ${b.domain}: not verified`);
    for (const a of b.aliases) {
      const key = `${a.kind}:${aliasValue(a.kind, a.value)}`;
      const owner = aliasOwner.get(key);
      if (owner && owner !== b.domain) errs.push(`alias ${key}: claimed by ${owner} and ${b.domain}`);
      aliasOwner.set(key, b.domain);
    }
  }
  for (const b of s.brands) {
    if (b.parent && !domains.has(b.parent)) errs.push(`brand ${b.domain}: parent ${b.parent} not in seed`);
    if (b.parent === b.domain) errs.push(`brand ${b.domain}: parent is itself`);
  }

  const slugs = new Set<string>();
  const urls = new Set<string>();
  for (const p of s.programs) {
    const id = p.slug || p.url;
    if (!domains.has(p.brandDomain)) errs.push(`program ${id}: brand ${p.brandDomain} not in brands.json`);
    if (slugs.has(p.slug)) errs.push(`program ${id}: duplicate slug`);
    slugs.add(p.slug);
    if (urls.has(p.url)) errs.push(`program ${id}: duplicate url`);
    urls.add(p.url);
    if (!/^https:\/\//.test(p.url)) errs.push(`program ${id}: url must be https`);
    if (!PROGRAM_KINDS.has(p.kind)) errs.push(`program ${id}: bad kind ${p.kind}`);
    if (!PAY_MODELS.has(p.payModel)) errs.push(`program ${id}: bad payModel ${p.payModel}`);
    if (!STATUSES.has(p.status)) errs.push(`program ${id}: bad status ${p.status}`);
    if (!HOSTS.has(p.platformHost)) errs.push(`program ${id}: bad platformHost ${p.platformHost}`);
    if (p.contactEmail && !ROLE_EMAIL.test(p.contactEmail)) errs.push(`program ${id}: contact email is not a role address`);
    if (!DATE.test(p.verified?.at ?? "") || p.verified.status !== 200) errs.push(`program ${id}: not verified by fetch`);
    // Every stated term needs its source; evidence stays short.
    for (const f of ["payModel", "payMin", "payMax", "commissionPct", "commissionMonths", "cookieDays", "cpmUsd", "cpaUsd", "capPerPostUsd", "minAudience"] as const) {
      const v = p[f];
      if (v !== null && v !== "unknown" && !p.fieldSources[f]) errs.push(`program ${id}: ${f} has no fieldSource`);
    }
    for (const [f, e] of Object.entries(p.evidence)) if (e.length > 280) errs.push(`program ${id}: evidence ${f} > 280 chars`);
    if (p.commissionPct !== null && (p.commissionPct <= 0 || p.commissionPct > 100)) errs.push(`program ${id}: commissionPct out of range`);
  }

  const feeds = new Set<string>();
  for (const n of [...s.newsletters, ...s.podcasts]) {
    if (!/^https?:\/\//.test(n.feedUrl)) errs.push(`feed ${n.title}: bad feedUrl`);
    if (feeds.has(n.feedUrl)) errs.push(`feed ${n.feedUrl}: duplicate`);
    feeds.add(n.feedUrl);
    if (/youtube\.com|youtu\.be/i.test(n.feedUrl)) errs.push(`feed ${n.feedUrl}: YouTube feeds are never polled`);
  }
  return errs;
}

export function aliasValue(kind: string, value: string): string {
  if (kind === "name") return normName(value);
  return value.trim().toLowerCase();
}

export interface BrandAliasPlan {
  domain: string;
  kind: string;
  value: string;
  ambiguous: boolean;
}

/** Aliases to insert for a seed brand: its own name, its seed aliases (names normalised, domains lower-cased). */
export function aliasesFor(b: SeedBrand): BrandAliasPlan[] {
  const out = new Map<string, BrandAliasPlan>();
  const add = (kind: string, raw: string) => {
    const value = aliasValue(kind, raw);
    if (!value || (kind === "domain" && value === b.domain)) return;
    const ambiguous = kind === "name" ? isAmbiguousName(raw) || isAmbiguousName(value) : false;
    out.set(`${kind}:${value}`, { domain: b.domain, kind, value, ambiguous });
  };
  add("name", b.name);
  for (const a of b.aliases) add(a.kind, a.value);
  return [...out.values()];
}

/**
 * Aliases for the whole seed. A name two seed brands share once normalised ("Runway" for runway.com and runway.team,
 * "Paramount" / "Paramount+") is dropped for both: neither may claim it, the domains still match.
 */
export function planAliases(brands: SeedBrand[]): BrandAliasPlan[] {
  const all = brands.flatMap(aliasesFor);
  const owners = new Map<string, Set<string>>();
  for (const a of all) {
    const k = `${a.kind}:${a.value}`;
    owners.set(k, (owners.get(k) ?? new Set()).add(a.domain));
  }
  return all.filter((a) => (owners.get(`${a.kind}:${a.value}`)?.size ?? 0) === 1);
}

/** Stable unique slugs for new rows: base slug, then base-<tld>, then numbered. */
export function assignSlugs(names: { key: string; name: string; domain?: string }[], taken: Set<string>): Map<string, string> {
  const out = new Map<string, string>();
  for (const n of names) {
    const base = slugify(n.name) || (n.domain ? slugify(n.domain) : "") || "item";
    let slug = base;
    if (taken.has(slug) && n.domain) slug = slugify(n.domain);
    for (let i = 2; taken.has(slug); i++) slug = `${base}-${i}`;
    taken.add(slug);
    out.set(n.key, slug);
  }
  return out;
}
