"use client";
/**
 * Loading feedback for in-site navigation, mounted once inside <main> (root layout). PendingLink and FilterSelect
 * announce a pending navigation on window (navState.ts NAV_EVENT); until the new page renders, this swaps the
 * content area for skeleton modules shaped like the destination — or, when only the search params change (a filter,
 * a page number), just the result list for a grid of card skeletons.
 *
 * Not an overlay: the stale content is taken out of the flow (globals.css, [data-nav-busy]) and the skeleton stands
 * in its place, so the header and footer stay where they are and nothing intercepts a click. The swapped region is
 * aria-busy for as long as it shows a skeleton, and keeps the height it had: the page must not get shorter under the
 * reader, because the browser stores the scroll position of the entry being left when the router pushes the new one
 * (a clamped or reset position is where Back would return to). The page skeleton is sticky inside that height, so it
 * is in view wherever the reader has scrolled to. That height is measured when the navigation is announced, never
 * while swapping: a layout computed with the skeleton already above the still-visible old content makes the
 * browser's scroll anchoring move the page down by the skeleton's height.
 *
 * State machine: idle → armed by a pending announcement → shown after NAV_SKELETON_DELAY_MS (a navigation that lands
 * sooner never flashes a skeleton) → idle when the router's URL changes (read in render, so the skeleton leaves in
 * the same commit that brings the new page), when the link that started it announces the end, on back/forward, on a
 * page restored from the back-forward cache, or after NAV_SKELETON_MAX_MS whatever happened (a navigation that never
 * settles must not leave the page hidden).
 */
import { Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { usePathname, useSearchParams } from "next/navigation";
import { PageSkeleton, ResultsSkeleton } from "./Skeletons";
import { NAV_EVENT, classifyNav, findResultsRegion, skeletonShape, type NavEventDetail, type SkeletonShape } from "./navState";

export const NAV_SKELETON_DELAY_MS = 80;
export const NAV_SKELETON_MAX_MS = 8_000;
/** On the swapped element, with the mode as its value; globals.css hides its other children. */
const BUSY_ATTR = "data-nav-busy";

interface Target {
  /** "main": the whole content area. "results": only `region`, a result list. */
  mode: "main" | "results";
  shape: SkeletonShape;
  region: HTMLElement | null;
  /** The swapped element's height when the navigation was announced, kept while the skeleton stands in. */
  height: number;
  /** Where the sticky site header ends (it is two rows tall on a phone): the page skeleton sticks just below it. */
  top: number;
}

interface PendingNav extends Target {
  id: number;
  href: string;
  /** The router's URL when it started; a different one means the navigation landed. */
  fromKey: string;
  shown: boolean;
}

function targetOf(d: NavEventDetail): Target | null {
  const kind = classifyNav(window.location.href, d.href);
  if (kind === "none") return null;
  const whole = (shape: SkeletonShape): Target => {
    const header = document.querySelector("header")?.getBoundingClientRect().bottom ?? 0;
    return { mode: "main", shape, region: null, height: document.querySelector("main")?.offsetHeight ?? 0, top: Math.min(Math.max(Math.round(header), 0), 240) };
  };
  if (kind === "path") return whole(skeletonShape(new URL(d.href, window.location.href).pathname));
  const region = findResultsRegion(d.source);
  if (region) return { mode: "results", shape: "list", region, height: region.offsetHeight, top: 0 };
  // A filter or pager with no result list to aim at: the content area loads, in the shape of the page it stays on.
  // Any other link that only changes the query (a tab, a sort) keeps its own dimmed state and nothing else.
  return d.results ? whole(skeletonShape(window.location.pathname)) : null;
}

export function NavSkeleton() {
  // useSearchParams needs a Suspense boundary on statically rendered pages; nothing renders until a navigation.
  return (
    <Suspense fallback={null}>
      <Watcher />
    </Suspense>
  );
}

function Watcher() {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const key = `${pathname}?${search}`;
  const [nav, setNav] = useState<PendingNav | null>(null);
  const keyRef = useRef(key);
  const navRef = useRef<PendingNav | null>(null);
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    keyRef.current = key;
  }, [key]);

  useEffect(() => {
    let showTimer: number | undefined;
    let maxTimer: number | undefined;
    let seq = 0;
    // The URL a skeleton was last withdrawn on, for the rest of that task (a microtask clears it): see onNav.
    let justShownOn: string | null = null;
    const clearTimers = () => {
      window.clearTimeout(showTimer);
      window.clearTimeout(maxTimer);
    };
    const set = (next: PendingNav | null) => {
      navRef.current = next;
      setNav(next);
    };
    const stop = () => {
      clearTimers();
      const cur = navRef.current;
      if (!cur) return;
      if (cur.shown) {
        justShownOn = cur.fromKey;
        queueMicrotask(() => (justShownOn = null));
      }
      set(null);
    };
    const onNav = (e: Event) => {
      const d = (e as CustomEvent<NavEventDetail>).detail;
      if (!d || typeof d.href !== "string") return;
      const cur = navRef.current;
      if (!d.pending) {
        // Only the navigation on show ends it: an earlier link, superseded by a second click, reports its end too.
        if (cur && cur.href === d.href) stop();
        return;
      }
      const target = targetOf(d);
      if (!target) return;
      clearTimers();
      const id = ++seq;
      // A second click while a skeleton is up keeps it up, with no blink back to the old page for another 80 ms. The
      // first link reports its end in the same commit, just before the second reports its start: hence justShownOn.
      const shown = cur ? cur.shown && cur.fromKey === keyRef.current : justShownOn === keyRef.current;
      set({ ...target, id, href: d.href, fromKey: keyRef.current, shown });
      if (!shown) {
        showTimer = window.setTimeout(() => {
          const n = navRef.current;
          if (n && n.id === id) set({ ...n, shown: true });
        }, NAV_SKELETON_DELAY_MS);
      }
      maxTimer = window.setTimeout(stop, NAV_SKELETON_MAX_MS);
    };
    const onHistory = () => stop();
    const onPageShow = (e: PageTransitionEvent) => {
      if (e.persisted) stop();
    };
    window.addEventListener(NAV_EVENT, onNav);
    window.addEventListener("popstate", onHistory);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      clearTimers();
      window.removeEventListener(NAV_EVENT, onNav);
      window.removeEventListener("popstate", onHistory);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, []);

  const active = nav !== null && nav.shown && nav.fromKey === key;
  const mode = active ? nav.mode : null;
  const region = active ? nav.region : null;
  const height = active ? nav.height : 0;

  // Before paint, in the commit that shows or withdraws the skeleton: the swapped element hides its stale children
  // and holds its height (see the header). Writes only: nothing here may read layout.
  useLayoutEffect(() => {
    if (!mode) return;
    const el = mode === "main" ? host.current?.closest("main") : region;
    if (!el) return;
    const minHeight = el.style.getPropertyValue("min-height");
    el.style.setProperty("min-height", `${height}px`);
    el.setAttribute("aria-busy", "true");
    el.setAttribute(BUSY_ATTR, mode);
    return () => {
      el.removeAttribute("aria-busy");
      el.removeAttribute(BUSY_ATTR);
      // An empty value removes the property again.
      el.style.setProperty("min-height", minHeight);
    };
  }, [mode, region, height]);

  if (!active) return null;
  if (nav.mode === "results" && nav.region) {
    return createPortal(
      <div data-nav-skeleton="" className="nav-skel" aria-hidden="true">
        <ResultsSkeleton />
      </div>,
      nav.region,
    );
  }
  return (
    <div ref={host} data-nav-skeleton="" className="nav-skel nav-skel-page" style={{ top: nav.top }} aria-hidden="true">
      <PageSkeleton shape={nav.shape} />
    </div>
  );
}
