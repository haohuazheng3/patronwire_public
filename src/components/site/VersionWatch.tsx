"use client";
/**
 * Loads the new version of the site into a page that was left open (PickupChecker, 2026-11-21: the Home Screen app
 * did not show a feature that was already live). An open page is pinned to the deployment it came from:
 * router.refresh() and every link keep answering from the old build until the document itself is loaded again, which
 * a Home Screen app that is only ever sent to the background may not do for days.
 *
 * When the page comes back after 20 seconds away (and every 5 minutes while it stays open) it asks /api/version which
 * build is live. If that is not the one this page was rendered by (`id`, from the layout), the page reloads once it
 * will not cost the reader anything: on screen, no dialog open, no field being typed in. One reload per new deployment
 * at most (sessionStorage), so a mismatch that a reload does not cure can never loop.
 *
 * It asks at once, too, when one of the page's own scripts or stylesheets fails to load, or a lazy chunk does: after a
 * deployment the old build's files are gone, and until the reload the page is half alive (a button whose code never
 * arrives does nothing). PickupChecker, 2026-11-25: FlowGlance showed about 500 such failures a week, each deployment
 * leaving some.
 *
 * The id comes from the server as a prop: Next.js writes it on <html data-dpl-id> too, but takes that attribute away
 * again once the page has started (seen in Chrome on production, 2026-11-21), so the DOM cannot be asked.
 *
 * It is the commit the build was made from (SITE_BUILD in next.config.ts), not Vercel's deployment id: the site is
 * normally built in GitHub Actions, where no deployment id exists at build time (PickupChecker, 2026-12-01 → 12-02:
 * /api/version answered "" and this watch did nothing). The question is one static file from the CDN, so asking
 * often costs next to nothing.
 */
import { useEffect } from "react";

const AWAY_MS = 20_000;
const EVERY_MS = 5 * 60_000;
const DONE_KEY = "pw_reloaded_to";

/** One of the build's own files (a script, a stylesheet, a lazy chunk): what a deployment replaces. */
export function isBuildFile(url: string): boolean {
  return url.includes("/_next/static/");
}

/** A lazy chunk that did not arrive, as the bundler's loader reports it (webpack, Turbopack). */
export function isChunkLoadError(reason: unknown): boolean {
  const r = reason as { name?: unknown; message?: unknown } | null | undefined;
  return r?.name === "ChunkLoadError" || /Loading (CSS )?chunk [^ ]+ failed/i.test(String(r?.message ?? ""));
}

export function VersionWatch({ id }: { /** The build that rendered this page (SITE_BUILD: its commit), "" when unknown. */ id: string }) {
  useEffect(() => {
    // No id (a local run): nothing to compare.
    const mine = id;
    if (!mine) return;
    let last = Date.now();
    let hiddenAt: number | null = document.visibilityState === "hidden" ? Date.now() : null;
    let live = "";
    const inUse = () => Boolean(document.querySelector("dialog[open]")) || /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName ?? "");
    const reloadWhenFree = () => {
      if (!live || document.visibilityState !== "visible" || inUse()) return;
      try {
        if (sessionStorage.getItem(DONE_KEY) === live) return;
        sessionStorage.setItem(DONE_KEY, live);
      } catch {
        return; /* storage blocked: without the once-only mark, do not reload on our own */
      }
      window.location.reload();
    };
    const check = async () => {
      last = Date.now();
      try {
        const r = await fetch("/api/version", { cache: "no-store" });
        if (!r.ok) return;
        const j = (await r.json()) as { id?: string };
        if (j.id && j.id !== mine) {
          live = j.id;
          reloadWhenFree();
        }
      } catch {
        /* offline: the next return asks again */
      }
    };
    const again = () => {
      if (live) reloadWhenFree();
      else void check();
    };
    // A file of ours that did not arrive. Often it is just a dropped connection, so the deployment is asked first
    // (at most every 5 seconds: a page can miss several chunks at once) and only a newer one reloads the page.
    let askedAt = 0;
    const missing = () => {
      if (live) {
        reloadWhenFree();
        return;
      }
      if (Date.now() - askedAt < 5_000) return;
      askedAt = Date.now();
      void check();
    };
    const onAssetError = (e: Event) => {
      const el = e.target;
      const url = el instanceof HTMLScriptElement ? el.src : el instanceof HTMLLinkElement ? el.href : "";
      if (isBuildFile(url)) missing();
    };
    const onRejection = (e: PromiseRejectionEvent) => {
      if (isChunkLoadError(e.reason)) missing();
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        hiddenAt = Date.now();
        return;
      }
      const away = hiddenAt != null ? Date.now() - hiddenAt : 0;
      hiddenAt = null;
      if (live || away >= AWAY_MS) again();
    };
    const onShow = (e: PageTransitionEvent) => {
      if (e.persisted) again();
    };
    const tick = window.setInterval(() => {
      if (document.visibilityState === "visible" && (live || Date.now() - last >= EVERY_MS)) again();
    }, 60_000);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pageshow", onShow);
    window.addEventListener("error", onAssetError, true); // a failed <script>/<link> does not bubble: capture
    window.addEventListener("unhandledrejection", onRejection);
    return () => {
      window.clearInterval(tick);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pageshow", onShow);
      window.removeEventListener("error", onAssetError, true);
      window.removeEventListener("unhandledrejection", onRejection);
    };
  }, [id]);
  return null;
}
