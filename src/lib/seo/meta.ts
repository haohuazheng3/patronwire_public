/**
 * Page metadata helpers: absolute URLs, canonical paths and the robots rule for a page.
 *
 * Robots: the whole site is noindex until NEXT_PUBLIC_INDEXABLE=1 (root layout + robots.txt). A page that should be
 * indexed simply inherits; a thin page (creator pages, brands with too little evidence, categories with < 5 brands,
 * filtered directory views) is noindex,follow so its links still pass and the page can be found once it grows.
 */
import type { Metadata } from "next";

export const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL ?? "https://patronwire.com").replace(/\/$/, "");
export const SITE_NAME = "PatronWire";

export function absUrl(path: string): string {
  if (/^https?:\/\//.test(path)) return path;
  return `${SITE_URL}${path.startsWith("/") ? path : `/${path}`}`;
}

export function siteIndexable(): boolean {
  return process.env.NEXT_PUBLIC_INDEXABLE === "1";
}

/** undefined = inherit the layout's rule; otherwise an explicit noindex (follow unless the site is closed). */
export function pageRobots(indexable: boolean): Metadata["robots"] | undefined {
  if (!siteIndexable()) return { index: false, follow: false };
  return indexable ? undefined : { index: false, follow: true };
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
}

export function pageMeta(i: PageMetaInput): Metadata {
  const robots = pageRobots(i.indexable ?? true);
  return {
    title: i.absoluteTitle ? { absolute: i.title } : i.title,
    description: i.description,
    alternates: { canonical: i.path },
    openGraph: { title: i.title, description: i.description, url: i.path, type: i.ogType ?? "website", siteName: SITE_NAME },
    twitter: { card: "summary_large_image", title: i.title, description: i.description },
    ...(robots ? { robots } : {}),
  };
}

/** The sign-in sheet (SignInHost) opens on ?signin=1; `next` brings the person back to where they were. */
export function signInHref(next?: string): string {
  return next ? `?signin=1&next=${encodeURIComponent(next)}` : "?signin=1";
}
