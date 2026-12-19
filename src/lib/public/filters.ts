/**
 * Server-side filtering, sorting and pagination for the public directories (/brands, /programs) over the read
 * model. Everything here is pure: parse untrusted searchParams into a validated filter, apply it to snapshot
 * arrays, and build canonical hrefs back (only non-default values, stable key order, page reset on change).
 */
import type { BrandCard, ProgramCard } from "@/lib/readmodel/types";
import { CATEGORY_BY_SLUG, PLATFORMS, PROGRAM_TYPES, type Platform } from "@/lib/intel/taxonomy";

export type SearchParams = Record<string, string | string[] | undefined>;

export const BRANDS_PER_PAGE = 24;
export const PROGRAMS_PER_PAGE = 24;
const MAX_Q = 80;

function first(v: string | string[] | undefined): string {
  return (Array.isArray(v) ? v[0] : v ?? "").trim();
}

function pageOf(v: string | string[] | undefined): number {
  const n = Number.parseInt(first(v), 10);
  return Number.isFinite(n) && n >= 1 && n <= 10_000 ? n : 1;
}

function cleanQ(v: string | string[] | undefined): string {
  return first(v).replace(/\s+/g, " ").slice(0, MAX_Q);
}

/* ------------------------------------------------------------------ brands */

export const BRAND_SORTS = [
  { id: "active", label: "Most active (90 days)" },
  { id: "recent", label: "Most recent sponsorship" },
  { id: "new", label: "Newest sponsors" },
  { id: "creators", label: "Most creators paid" },
  { id: "all", label: "Most sponsorships (all time)" },
  { id: "name", label: "Name A–Z" },
] as const;
export type BrandSort = (typeof BRAND_SORTS)[number]["id"];

export const MOMENTUMS = ["active", "new", "cooling", "dormant"] as const;
export type Momentum = (typeof MOMENTUMS)[number];

export interface BrandFilters {
  q: string;
  category: string | null;
  platform: Platform | null;
  momentum: Momentum | null;
  small: boolean;
  program: boolean;
  sort: BrandSort;
  page: number;
}

export const DEFAULT_BRAND_FILTERS: BrandFilters = { q: "", category: null, platform: null, momentum: null, small: false, program: false, sort: "active", page: 1 };

export function parseBrandFilters(sp: SearchParams): BrandFilters {
  const category = first(sp.category);
  const platform = first(sp.platform);
  const momentum = first(sp.momentum);
  const sort = first(sp.sort);
  return {
    q: cleanQ(sp.q),
    category: CATEGORY_BY_SLUG[category] ? category : null,
    platform: PLATFORMS.some((p) => p.id === platform) ? (platform as Platform) : null,
    momentum: (MOMENTUMS as readonly string[]).includes(momentum) ? (momentum as Momentum) : null,
    small: first(sp.small) === "1",
    program: first(sp.program) === "1",
    sort: BRAND_SORTS.some((s) => s.id === sort) ? (sort as BrandSort) : "active",
    page: pageOf(sp.page),
  };
}

/** True when anything other than the page number narrows or reorders the list (filtered views are noindex). */
export function hasBrandFilters(f: BrandFilters): boolean {
  return Boolean(f.q || f.category || f.platform || f.momentum || f.small || f.program || f.sort !== "active");
}

function norm(s: string): string {
  return s.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
}

export function matchesQuery(b: Pick<BrandCard, "name" | "domain" | "categories">, q: string): boolean {
  if (!q) return true;
  const needle = norm(q);
  const hay = norm(`${b.name} ${b.domain} ${b.categories.map((c) => CATEGORY_BY_SLUG[c]?.name ?? c).join(" ")}`);
  return needle.split(" ").every((w) => hay.includes(w));
}

export function filterBrands(brands: BrandCard[], f: BrandFilters): BrandCard[] {
  return brands.filter(
    (b) =>
      (!f.category || b.categories.includes(f.category)) &&
      (!f.platform || b.platforms.includes(f.platform)) &&
      (!f.momentum || b.momentum === f.momentum) &&
      (!f.small || b.smallCreatorFriendly) &&
      (!f.program || b.hasOpenProgram) &&
      matchesQuery(b, f.q),
  );
}

const time = (iso: string | null | undefined) => (iso ? Date.parse(iso) || 0 : 0);

export function sortBrands(brands: BrandCard[], sort: BrandSort): BrandCard[] {
  const out = [...brands];
  const byName = (a: BrandCard, b: BrandCard) => a.name.localeCompare(b.name, "en", { sensitivity: "base" });
  const cmp: Record<BrandSort, (a: BrandCard, b: BrandCard) => number> = {
    active: (a, b) => b.sponsorships90d - a.sponsorships90d || b.sponsorships30d - a.sponsorships30d || time(b.lastSeenAt) - time(a.lastSeenAt) || byName(a, b),
    recent: (a, b) => time(b.lastSeenAt) - time(a.lastSeenAt) || b.sponsorships90d - a.sponsorships90d || byName(a, b),
    new: (a, b) => time(b.firstSeenAt) - time(a.firstSeenAt) || byName(a, b),
    creators: (a, b) => b.creators90d - a.creators90d || b.sponsorships90d - a.sponsorships90d || byName(a, b),
    all: (a, b) => b.sponsorshipsAll - a.sponsorshipsAll || byName(a, b),
    name: byName,
  };
  return out.sort(cmp[sort]);
}

export interface Page<T> {
  items: T[];
  page: number;
  pages: number;
  total: number;
  from: number; // 1-based index of the first item shown (0 when empty)
  to: number;
}

/** Clamp the page into range; an out-of-range page shows the last page rather than an empty list. */
export function paginate<T>(items: T[], page: number, perPage: number): Page<T> {
  const total = items.length;
  const pages = Math.max(1, Math.ceil(total / perPage));
  const p = Math.min(Math.max(1, Math.floor(page) || 1), pages);
  const start = (p - 1) * perPage;
  const slice = items.slice(start, start + perPage);
  return { items: slice, page: p, pages, total, from: slice.length ? start + 1 : 0, to: start + slice.length };
}

/** Page numbers to show around the current one: [1, "…", 4, 5, 6, "…", 20]. */
export function pageWindow(page: number, pages: number, radius = 1): (number | "…")[] {
  if (pages <= 1) return [1];
  const set = new Set<number>([1, pages]);
  for (let i = page - radius; i <= page + radius; i++) if (i >= 1 && i <= pages) set.add(i);
  const nums = [...set].sort((a, b) => a - b);
  const out: (number | "…")[] = [];
  for (let i = 0; i < nums.length; i++) {
    if (i > 0 && nums[i] - nums[i - 1] > 1) out.push("…");
    out.push(nums[i]);
  }
  return out;
}

/** Canonical query string for brand filters, with `patch` applied; changing a filter resets the page to 1. */
export function brandHref(f: BrandFilters, patch: Partial<BrandFilters> = {}): string {
  const resetPage = Object.keys(patch).some((k) => k !== "page");
  const n: BrandFilters = { ...f, ...patch, page: patch.page ?? (resetPage ? 1 : f.page) };
  const qs = new URLSearchParams();
  if (n.q) qs.set("q", n.q);
  if (n.category) qs.set("category", n.category);
  if (n.platform) qs.set("platform", n.platform);
  if (n.momentum) qs.set("momentum", n.momentum);
  if (n.small) qs.set("small", "1");
  if (n.program) qs.set("program", "1");
  if (n.sort !== "active") qs.set("sort", n.sort);
  if (n.page > 1) qs.set("page", String(n.page));
  const s = qs.toString();
  return s ? `/brands?${s}` : "/brands";
}

/* ------------------------------------------------------------------ brand search (API) */

export interface BrandSearchResult {
  slug: string;
  name: string;
  domain: string;
  categories: string[];
  sponsorships90d: number;
}

/**
 * Typeahead ranking over the brand index: exact name/domain, then prefix, then word prefix, then substring;
 * ties broken by 90-day activity. Case- and accent-insensitive.
 */
export function searchBrands(brands: BrandCard[], q: string, limit = 10): BrandSearchResult[] {
  const needle = norm(q.trim()).slice(0, MAX_Q);
  if (!needle) return [];
  const scored: { b: BrandCard; score: number }[] = [];
  for (const b of brands) {
    const name = norm(b.name);
    const domain = norm(b.domain);
    let score = 0;
    if (name === needle || domain === needle) score = 100;
    else if (name.startsWith(needle) || domain.startsWith(needle)) score = 80;
    else if (name.split(/[\s\-_.]+/).some((w) => w.startsWith(needle))) score = 60;
    else if (name.includes(needle) || domain.includes(needle)) score = 40;
    if (score > 0) scored.push({ b, score });
  }
  scored.sort((x, y) => y.score - x.score || y.b.sponsorships90d - x.b.sponsorships90d || x.b.name.localeCompare(y.b.name));
  return scored.slice(0, Math.max(1, Math.min(limit, 25))).map(({ b }) => ({
    slug: b.slug,
    name: b.name,
    domain: b.domain,
    categories: b.categories,
    sponsorships90d: b.sponsorships90d,
  }));
}

/* ------------------------------------------------------------------ programs */

export const PROGRAM_STATUSES = ["open", "waitlist", "invite_only", "closed", "unknown"] as const;
export const PAY_MODELS = ["flat_fee", "cpm", "rev_share", "cpa", "cpl", "hybrid", "product_only", "unknown"] as const;

export interface ProgramFilters {
  q: string;
  type: string | null; // PROGRAM_TYPES slug
  category: string | null;
  pay: string | null; // pay model
  status: string | null; // null = open + waitlist + invite_only (anything you can still join); "all" = everything
  page: number;
}

export function parseProgramFilters(sp: SearchParams): ProgramFilters {
  const type = first(sp.type);
  const category = first(sp.category);
  const pay = first(sp.pay);
  const status = first(sp.status);
  return {
    q: cleanQ(sp.q),
    type: PROGRAM_TYPES.some((t) => t.slug === type) ? type : null,
    category: CATEGORY_BY_SLUG[category] ? category : null,
    pay: (PAY_MODELS as readonly string[]).includes(pay) ? pay : null,
    status: status === "all" || (PROGRAM_STATUSES as readonly string[]).includes(status) ? status : null,
    page: pageOf(sp.page),
  };
}

export function hasProgramFilters(f: ProgramFilters): boolean {
  return Boolean(f.q || f.type || f.category || f.pay || f.status);
}

/** A program belongs to a type when its kind or its pay model is listed for that type. */
export function programMatchesType(p: Pick<ProgramCard, "kind" | "payModel">, typeSlug: string): boolean {
  const t = PROGRAM_TYPES.find((x) => x.slug === typeSlug);
  if (!t) return false;
  return t.kinds.includes(p.kind) || t.payModels.includes(p.payModel);
}

const JOINABLE = new Set(["open", "waitlist", "invite_only"]);

export function filterPrograms(programs: ProgramCard[], f: ProgramFilters): ProgramCard[] {
  const q = norm(f.q);
  return programs.filter((p) => {
    if (f.type && !programMatchesType(p, f.type)) return false;
    if (f.category && !p.categories.includes(f.category) ) return false;
    if (f.pay && p.payModel !== f.pay) return false;
    if (f.status === null && !JOINABLE.has(p.status)) return false;
    if (f.status && f.status !== "all" && p.status !== f.status) return false;
    if (q) {
      const hay = norm(`${p.title} ${p.brand.name} ${p.brand.domain} ${p.summary ?? ""}`);
      if (!q.split(" ").every((w) => hay.includes(w))) return false;
    }
    return true;
  });
}

const STATUS_RANK: Record<string, number> = { open: 0, waitlist: 1, invite_only: 2, unknown: 3, closed: 4 };

/** Open first, cash before credits, verified before auto, then most recently changed or found. */
export function sortPrograms(programs: ProgramCard[]): ProgramCard[] {
  const cash = (p: ProgramCard) => (p.payModel === "product_only" || p.payModel === "unknown" ? 1 : 0);
  return [...programs].sort(
    (a, b) =>
      (STATUS_RANK[a.status] ?? 9) - (STATUS_RANK[b.status] ?? 9) ||
      cash(a) - cash(b) ||
      (a.reviewState === "verified" ? 0 : 1) - (b.reviewState === "verified" ? 0 : 1) ||
      time(b.lastChangedAt ?? b.firstSeenAt) - time(a.lastChangedAt ?? a.firstSeenAt) ||
      a.title.localeCompare(b.title),
  );
}

export function programHref(f: ProgramFilters, patch: Partial<ProgramFilters> = {}, base = "/programs"): string {
  const resetPage = Object.keys(patch).some((k) => k !== "page");
  const n: ProgramFilters = { ...f, ...patch, page: patch.page ?? (resetPage ? 1 : f.page) };
  const qs = new URLSearchParams();
  if (n.q) qs.set("q", n.q);
  if (n.type && base === "/programs") qs.set("type", n.type);
  if (n.category) qs.set("category", n.category);
  if (n.pay) qs.set("pay", n.pay);
  if (n.status) qs.set("status", n.status);
  if (n.page > 1) qs.set("page", String(n.page));
  const s = qs.toString();
  return s ? `${base}?${s}` : base;
}
