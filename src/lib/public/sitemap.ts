/**
 * Sitemap model (pure; tested): which part files exist and what each lists. The index lives at /sitemap.xml,
 * parts at /sitemaps/<part>.xml, the blog's at /blog/sitemap.xml. Only indexable URLs are listed: creator pages
 * never (noindex). The publisher's SitemapIndex is filtered again here with the same rules the pages use for their
 * robots tag (`SitemapGate`), so a noindex page is never submitted even if the publisher lists it: category pages
 * need MIN_INDEXABLE_BRANDS brands, program pages must be indexable (programIndexable) and exist in the index.
 * Platform category pages (/podcast-sponsors/<slug>, /newsletter-sponsors/<slug>) are added from their own
 * snapshots when the route read them, since the publisher doesn't list them.
 */
import type { HomeSnapshot, ProgramIndex, SitemapIndex } from "@/lib/readmodel/types";
import { CONTENT_UPDATED, LEGAL_UPDATED } from "@/content/site";
import { MIN_INDEXABLE_BRANDS } from "./categoryCopy";
import { programIndexable } from "./programTerms";
import type { UrlEntry } from "./xml";

/**
 * What the pages themselves know about indexability. Null fields (snapshot not read or missing) mean "no extra
 * filter". `categoryBrands`: brand count per all-platform category slug (HomeSnapshot.categories — the same count
 * the category page's categoryIndexable reads). `platformBrands`: brand count per platform category path
 * ("podcast-sponsors/<slug>"), read from the platform snapshots those pages render (lib/public/data.ts
 * getPlatformCategoryBrands); when present, platform paths are filtered by it and the indexable ones missing from
 * the publisher's list are added.
 */
export interface SitemapGate {
  categoryBrands: ReadonlyMap<string, number> | null;
  programs: ReadonlyMap<string, { status: string; reviewState: string }> | null;
  platformBrands: ReadonlyMap<string, number> | null;
}

export const NO_GATE: SitemapGate = { categoryBrands: null, programs: null, platformBrands: null };

export function sitemapGate(home: HomeSnapshot | null, programs: ProgramIndex | null, platformBrands: ReadonlyMap<string, number> | null = null): SitemapGate {
  return {
    categoryBrands: home ? new Map(home.categories.map((c) => [c.slug, c.brands])) : null,
    programs: programs ? new Map(programs.programs.map((p) => [p.slug, { status: p.status, reviewState: p.reviewState }])) : null,
    platformBrands,
  };
}

function categoryListed(slug: string, gate: SitemapGate): boolean {
  const s = slug.replace(/^\/+/, "");
  if (s.includes("/")) return gate.platformBrands ? (gate.platformBrands.get(s) ?? 0) >= MIN_INDEXABLE_BRANDS : true;
  if (!gate.categoryBrands) return true;
  return (gate.categoryBrands.get(s) ?? 0) >= MIN_INDEXABLE_BRANDS;
}

/** Indexable platform category paths the publisher's list lacks (dated with the snapshot run). */
function platformExtras(listed: { slug: string }[], gate: SitemapGate, generatedAt: string): { slug: string; lastmod: string }[] {
  if (!gate.platformBrands) return [];
  const seen = new Set(listed.map((c) => categoryPath(c.slug)));
  const out: { slug: string; lastmod: string }[] = [];
  for (const [path, brands] of gate.platformBrands) {
    if (brands >= MIN_INDEXABLE_BRANDS && !seen.has(categoryPath(path))) out.push({ slug: path, lastmod: generatedAt });
  }
  return out;
}

function programListed(slug: string, gate: SitemapGate): boolean {
  if (!gate.programs) return true;
  const p = gate.programs.get(slug);
  return Boolean(p && programIndexable(p));
}

/** Well under the protocol's 50,000 URLs / 50 MB per file. */
export const SITEMAP_CHUNK = 40_000;

export type PartId = "pages" | "programs" | "categories" | "weeks" | `brands-${number}`;

export function brandChunks(sm: SitemapIndex | null): number {
  return Math.max(1, Math.ceil((sm?.brands.length ?? 0) / SITEMAP_CHUNK));
}

export function partIds(sm: SitemapIndex | null): PartId[] {
  const ids: PartId[] = ["pages"];
  for (let i = 0; i < brandChunks(sm); i++) ids.push(`brands-${i}`);
  ids.push("programs", "categories", "weeks");
  return ids;
}

/** "brands-3.xml" → "brands-3"; anything else → null. */
export function parsePart(file: string, sm: SitemapIndex | null): PartId | null {
  const m = /^([a-z]+(?:-\d{1,3})?)\.xml$/.exec(file);
  if (!m) return null;
  return (partIds(sm) as string[]).includes(m[1]) ? (m[1] as PartId) : null;
}

/** Category slugs from the publisher: "ai-tools" → /sponsors/ai-tools; a value with a slash is already a path. */
export function categoryPath(slug: string): string {
  const s = slug.replace(/^\/+/, "");
  return s.includes("/") ? `/${s}` : `/sponsors/${s}`;
}

const day = (iso: string | null | undefined) => (iso ? iso.slice(0, 10) : null);

export function staticPages(generatedAt: string | null): { path: string; lastmod: string | null }[] {
  const data = day(generatedAt);
  return [
    { path: "/", lastmod: data },
    { path: "/brands", lastmod: data },
    { path: "/feed", lastmod: data },
    { path: "/new-sponsors", lastmod: data },
    { path: "/programs", lastmod: data },
    { path: "/sponsors", lastmod: data },
    { path: "/podcast-sponsors", lastmod: data },
    { path: "/newsletter-sponsors", lastmod: data },
    { path: "/stats", lastmod: data },
    { path: "/pricing", lastmod: CONTENT_UPDATED },
    { path: "/how-it-works", lastmod: CONTENT_UPDATED },
    { path: "/methodology", lastmod: CONTENT_UPDATED },
    { path: "/about", lastmod: CONTENT_UPDATED },
    { path: "/faq", lastmod: CONTENT_UPDATED },
    { path: "/bot", lastmod: CONTENT_UPDATED },
    { path: "/contact", lastmod: CONTENT_UPDATED },
    { path: "/remove", lastmod: CONTENT_UPDATED },
    { path: "/privacy", lastmod: LEGAL_UPDATED },
    { path: "/terms", lastmod: LEGAL_UPDATED },
    { path: "/cookies", lastmod: LEGAL_UPDATED },
    { path: "/refunds", lastmod: LEGAL_UPDATED },
  ];
}

/** The URLs of one part, as absolute locs (abs = absUrl), minus pages that would answer noindex (see SitemapGate). */
export function partEntries(part: PartId, sm: SitemapIndex | null, abs: (p: string) => string, gate: SitemapGate = NO_GATE): UrlEntry[] {
  const e = (path: string, lastmod: string | null | undefined): UrlEntry => ({ loc: abs(path), lastmod: day(lastmod) });
  if (part === "pages") return staticPages(sm?.meta.generatedAt ?? null).map((p) => e(p.path, p.lastmod));
  if (!sm) return [];
  if (part === "programs") return sm.programs.filter((p) => programListed(p.slug, gate)).map((p) => e(`/programs/${p.slug}`, p.lastmod));
  if (part === "categories") {
    const listed = sm.categories.filter((c) => categoryListed(c.slug, gate));
    return [...listed, ...platformExtras(listed, gate, sm.meta.generatedAt)].map((c) => e(categoryPath(c.slug), c.lastmod));
  }
  if (part === "weeks") return sm.newSponsorWeeks.map((w) => e(`/new-sponsors/${w}`, null));
  const i = Number(part.slice("brands-".length));
  return sm.brands.slice(i * SITEMAP_CHUNK, (i + 1) * SITEMAP_CHUNK).map((b) => e(`/brands/${b.slug}`, b.lastmod));
}

/** A urlset that lists at least one URL. The blog's sitemap is an empty urlset until the first post is published. */
export function listsUrls(urlsetXml: string): boolean {
  return /<url>\s*<loc>[^<]+<\/loc>/.test(urlsetXml);
}

/**
 * The files the sitemap index names: every part, and the blog's sitemap only once it has a URL to list. An index
 * entry that leads to an empty urlset is a sitemap with nothing in it, which search consoles report as a problem.
 */
export function indexEntries(parts: UrlEntry[], blog: { loc: string; listed: boolean; lastmod?: string | null }): UrlEntry[] {
  return blog.listed ? [...parts, { loc: blog.loc, lastmod: day(blog.lastmod) }] : parts;
}

/** lastmod of a part file: the newest entry it lists (or the snapshot time). */
export function partLastmod(entries: UrlEntry[], fallback: string | null): string | null {
  let best: string | null = null;
  for (const x of entries) if (x.lastmod && (!best || x.lastmod > best)) best = x.lastmod;
  return best ?? day(fallback);
}
