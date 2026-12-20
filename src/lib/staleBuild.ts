/**
 * A page from the previous deployment asking for a script file the new deployment no longer serves. The lazy chunk
 * fails to load, React hands the failure to the error screen, and the person sees "something broke" for what a
 * reload fixes. So the error screens (app/error.tsx, app/global-error.tsx) reload once instead, and only show and
 * report the error when a reload did not help — which is then a real fault of the current build.
 */
const KEY = "pw_chunk_retry";
const ONCE_PER_MS = 5 * 60_000;

/** A lazy chunk that did not arrive, as the bundler's loader reports it (webpack, Turbopack). */
export function isChunkLoadError(error: unknown): boolean {
  const e = error as { name?: unknown; message?: unknown } | null | undefined;
  return e?.name === "ChunkLoadError" || /Loading (?:CSS )?chunk [^ ]+ failed|Failed to load chunk/i.test(String(e?.message ?? ""));
}

/** Whether a reload is still owed for this error: a chunk error, and this tab has not reloaded for one just now. Pure. */
export function shouldReload(error: unknown, lastReloadAt: number | null, now: number): boolean {
  return isChunkLoadError(error) && (lastReloadAt === null || now - lastReloadAt >= ONCE_PER_MS);
}

function lastReload(): number | null {
  const v = Number(sessionStorage.getItem(KEY));
  return Number.isFinite(v) && v > 0 ? v : null;
}

/** For rendering: true when the error screen should stay blank because the page is about to reload. */
export function staleBuildReloadPending(error: unknown): boolean {
  if (typeof window === "undefined") return false;
  try {
    return shouldReload(error, lastReload(), Date.now());
  } catch {
    return false; // storage blocked: without the once-only mark, never reload on our own
  }
}

/** Reloads the page once for a chunk error. True when a reload was started (then there is nothing to report). */
export function reloadForStaleBuild(error: unknown): boolean {
  if (typeof window === "undefined") return false;
  try {
    if (!shouldReload(error, lastReload(), Date.now())) return false;
    sessionStorage.setItem(KEY, String(Date.now()));
  } catch {
    return false;
  }
  window.location.reload();
  return true;
}
