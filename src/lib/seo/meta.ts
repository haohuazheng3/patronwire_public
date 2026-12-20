/**
 * Page metadata helpers: absolute URLs, canonical paths and the robots rule for a page.
 *
 * Robots: the whole site is noindex until NEXT_PUBLIC_INDEXABLE=1 (root layout + robots.txt). A page that should be
 * indexed simply inherits; a thin page (creator pages, brands with too little evidence, categories with < 5 brands,
 * filtered directory views) is noindex,follow so its links still pass and the page can be found once it grows.
 *
 * Social image: a page that sets `openGraph` replaces the layout's whole openGraph object, and with it the image the
 * root opengraph-image file added. So pageMeta names the default card itself; only a route whose own folder holds an
 * opengraph-image file (the home page, brand pages) leaves it out (`ownImage`), because a named image would win over
 * that file.
 */
import type { Metadata } from "next";

export const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL ?? "https://patronwire.com").replace(/\/$/, "");
export const SITE_NAME = "PatronWire";

/** Longest meta description search results show in full. */
export const META_DESCRIPTION_MAX = 160;

/** The site-wide social card (app/opengraph-image.tsx); keep the size and alt text in step with that file. */
export const DEFAULT_OG_IMAGE = { url: "/opengraph-image", type: "image/png", width: 1200, height: 630, alt: "PatronWire — see which brands sponsor creators like you" } as const;

export function absUrl(path: string): string {
  if (/^https?:\/\//.test(path)) return path;
  return `${SITE_URL}${path.startsWith("/") ? path : `/${path}`}`;
}

export function siteIndexable(): boolean {
  return process.env.NEXT_PUBLIC_INDEXABLE === "1";
}

/**
 * The layout's rule for every page that doesn't set its own: closed until the site is indexable; then index, follow,
 * with no limit on the text snippet, large image previews and full video previews.
 */
export function siteRobots(indexable: boolean = siteIndexable()): NonNullable<Metadata["robots"]> {
  if (!indexable) return { index: false, follow: false };
  return { index: true, follow: true, "max-snippet": -1, "max-image-preview": "large", "max-video-preview": -1 };
}

/** undefined = inherit the layout's rule; otherwise an explicit noindex (follow unless the site is closed). */
export function pageRobots(indexable: boolean): Metadata["robots"] | undefined {
  if (!siteIndexable()) return { index: false, follow: false };
  return indexable ? undefined : { index: false, follow: true };
}

/**
 * A description that fits a search result. Static pages write theirs to fit (tests/public/metaDescriptions.test.ts);
 * this is the net for descriptions built from data (a brand's counts, a week's brand names): cut at the last word
 * that fits, with an ellipsis.
 */
export function clampDescription(text: string, max = META_DESCRIPTION_MAX): string {
  const t = text.replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  const at = cut.lastIndexOf(" ");
  return `${(at > max * 0.6 ? cut.slice(0, at) : cut).replace(/[\s,;:.—–-]+$/, "")}…`;
}

/** The layout's title template adds this to every page title but the home page's. */
export const TITLE_SUFFIX = ` · ${SITE_NAME}`;
/** Longest full title (suffix included): Bing's Site Scan warns past 70 characters, and Google cuts near 60. */
export const TITLE_MAX = 70;

/**
 * Page titles built from data (a brand's or program's name, a category) are written as candidates from the most to
 * the least descriptive; this returns the first that fits TITLE_MAX once the " · PatronWire" suffix is added (or on
 * its own for an absolute title). When none fits, the last one is cut at a word with an ellipsis.
 */
export function fitTitle(candidates: string[], opts: { absolute?: boolean } = {}): string {
  const room = TITLE_MAX - (opts.absolute ? 0 : TITLE_SUFFIX.length);
  const list = candidates.map((c) => c.replace(/\s+/g, " ").trim()).filter(Boolean);
  for (const c of list) if (c.length <= room) return c;
  const last = list[list.length - 1] ?? SITE_NAME;
  const cut = last.slice(0, room - 1);
  const at = cut.lastIndexOf(" ");
  return `${(at > room * 0.5 ? cut.slice(0, at) : cut).replace(/[\s,;:.—–&/-]+$/, "")}…`;
}

export interface PageMetaInput {
  title: string;
  description: string;
  path: string;
  /** Default true. False → noindex,follow. */
  indexable?: boolean;
  /** Absolute title (no " · PatronWire" template). */
  absoluteTitle?: boolean;
  ogType?: "website" | "article" | "profile";
  /** The route's folder has its own opengraph-image file: don't name the default card. */
  ownImage?: boolean;
}

/**
 * The openGraph and twitter blocks of a page. Twitter gets no image of its own: Next fills it from openGraph, or
 * from the route's own image file.
 */
export function socialMeta(i: Pick<PageMetaInput, "title" | "description" | "path" | "ogType" | "ownImage">): Pick<Metadata, "openGraph" | "twitter"> {
  return {
    openGraph: { title: i.title, description: i.description, url: i.path, type: i.ogType ?? "website", siteName: SITE_NAME, ...(i.ownImage ? {} : { images: [DEFAULT_OG_IMAGE] }) },
    twitter: { card: "summary_large_image", title: i.title, description: i.description },
  };
}

export function pageMeta(i: PageMetaInput): Metadata {
  const robots = pageRobots(i.indexable ?? true);
  const description = clampDescription(i.description);
  return {
    title: i.absoluteTitle ? { absolute: i.title } : i.title,
    description,
    alternates: { canonical: i.path },
    ...socialMeta({ ...i, description }),
    ...(robots ? { robots } : {}),
  };
}

/** The sign-in sheet (SignInHost) opens on ?signin=1; `next` brings the person back to where they were. */
export function signInHref(next?: string): string {
  return next ? `?signin=1&next=${encodeURIComponent(next)}` : "?signin=1";
}
