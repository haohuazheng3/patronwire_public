/**
 * Navigation feedback, the part without React: the event links and filter controls announce a pending navigation
 * with, what kind of navigation it is, which skeleton stands in for the page it leads to, and where a result list
 * lives on the page. NavSkeleton (root layout) is the one listener. The pure functions are unit-tested in
 * tests/public/navSkeleton.test.ts.
 */
import { SIGNIN_PARAM } from "@/components/auth/signInState";

export const NAV_EVENT = "pw:nav";

export interface NavEventDetail {
  /** Absolute URL of the destination. */
  href: string;
  pending: boolean;
  /** The element that started it (the link, the select): a result list is looked up from here. */
  source?: Element | null;
  /** The control filters or pages a result list. Without a region to show it in, the whole content area loads. */
  results?: boolean;
}

export function announceNav(detail: NavEventDetail): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<NavEventDetail>(NAV_EVENT, { detail }));
}

/**
 * "path": another page, the content area is replaced. "query": the same page with other search params (a filter, a
 * page number), only its result list changes. "none": nothing to show a skeleton for — another origin, the same
 * document, or a link that opens the sign-in sheet (SignInHost opens it in place on every ?signin=1 link, whatever
 * its path, so no content changes).
 */
export type NavKind = "path" | "query" | "none";

function pathOf(u: URL): string {
  return u.pathname.length > 1 && u.pathname.endsWith("/") ? u.pathname.slice(0, -1) : u.pathname;
}

/** `from` is the page's absolute URL; `to` may be relative to it. */
export function classifyNav(from: string, to: string): NavKind {
  let a: URL;
  let b: URL;
  try {
    a = new URL(from);
    b = new URL(to, a);
  } catch {
    return "none";
  }
  if (a.origin !== b.origin) return "none";
  if (b.searchParams.get(SIGNIN_PARAM) === "1") return "none";
  if (pathOf(a) !== pathOf(b)) return "path";
  // Compared as parsed params: "?a=1&b=2" written with another encoding is still the same list.
  return new URLSearchParams(a.search).toString() === new URLSearchParams(b.search).toString() ? "none" : "query";
}

/** The four skeleton layouts; each roughly matches the pages listed in skeletonShape. */
export type SkeletonShape = "list" | "detail" | "doc" | "default";

/** One-column reading pages: legal and prose pages, the FAQ, forms, the feed. */
const DOC_ROOTS = new Set(["about", "bot", "cookies", "methodology", "privacy", "refunds", "terms", "faq", "how-it-works", "contact", "remove", "feed"]);
/** Directories whose every page is a hero pane over a grid of cards. */
const LIST_ROOTS = new Set(["sponsors", "podcast-sponsors", "newsletter-sponsors", "new-sponsors"]);
/** Directories with an entity page under them: /brands is a grid, /brands/<slug> a detail page. */
const ENTITY_ROOTS = new Set(["brands", "creators", "programs"]);

export function skeletonShape(pathname: string): SkeletonShape {
  const seg = pathname.split("/").filter(Boolean);
  const root = seg[0];
  if (!root) return "default";
  if (DOC_ROOTS.has(root)) return "doc";
  if (LIST_ROOTS.has(root)) return "list";
  // /blog and /blog/<category> list posts; /blog/<category>/<slug> is an article.
  if (root === "blog") return seg.length >= 3 ? "doc" : "list";
  if (ENTITY_ROOTS.has(root)) {
    if (seg.length === 1) return "list";
    // /programs/type/<type> is the directory again, narrowed to one type.
    return root === "programs" && seg[1] === "type" ? "list" : "detail";
  }
  return "default";
}

/** Set on a results container by a page that wants to name it; found without it on the directory pages (below). */
export const RESULTS_ATTR = "data-results";
/** Set by FilterSelect on its root: the <section> holding one is a directory's filter pane. */
export const FILTER_ATTR = "data-filter";
/** Set by Pagination on its <nav>: it sits inside the results it pages. */
export const RESULTS_NAV_ATTR = "data-results-nav";

/**
 * The element whose children are the result list a control filters or pages, or null. In order: an ancestor (or,
 * failing that, any element of the same <main>) marked data-results; the <section> a pagination nav sits in; the
 * <section> that follows the filter pane the control sits in — the layout of every directory page (filters in a
 * pane, results in the next section), so those pages need no marker. Anything else is not guessed at.
 */
export function findResultsRegion(source: Element | null | undefined): HTMLElement | null {
  if (!source || !source.isConnected) return null;
  const main = source.closest("main");
  if (!main) return null;
  const marked = source.closest<HTMLElement>(`[${RESULTS_ATTR}]`) ?? main.querySelector<HTMLElement>(`[${RESULTS_ATTR}]`);
  if (marked) return marked;
  const pager = source.closest(`[${RESULTS_NAV_ATTR}]`);
  if (pager) return pager.closest<HTMLElement>("section");
  const pane = source.closest("section");
  if (!pane || !pane.querySelector(`[${FILTER_ATTR}]`)) return null;
  const next = pane.nextElementSibling;
  return next instanceof HTMLElement && next.tagName === "SECTION" ? next : null;
}

/** Air between the sticky site header and the top of a revealed result list. */
const HEADER_GAP_PX = 16;
/** Used when no header is found: html's scroll-padding-top (6rem). */
const HEADER_FALLBACK_PX = 96;

/**
 * Where content stops being covered by the sticky site header, in viewport pixels. Measured, not assumed: the
 * header is one row on a wide screen and two on a phone (taller than html's scroll-padding-top, so scrollIntoView
 * would leave the first line of the list under it).
 */
function headerClearance(): number {
  const bottom = document.querySelector("header")?.getBoundingClientRect().bottom;
  return bottom && bottom > 0 ? Math.round(bottom) + HEADER_GAP_PX : HEADER_FALLBACK_PX;
}

/**
 * Brings the top of the result list into view when it is above the viewport (a "Next" at the bottom of a long
 * list): the skeleton, then the new page of results, appear where the reader is looking instead of off screen.
 * With no region to aim at the page goes to its top, as a navigation without scroll={false} would.
 */
export function revealResults(source: Element): void {
  const region = findResultsRegion(source);
  if (!region) {
    window.scrollTo(0, 0);
    return;
  }
  const clearance = headerClearance();
  const top = region.getBoundingClientRect().top;
  if (top < clearance) window.scrollBy(0, top - clearance);
}
