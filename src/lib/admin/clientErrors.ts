/**
 * Browser error reports (/api/errors, sent by app/error.tsx, app/global-error.tsx and the sign-in form). Accepted
 * reports are only counted in memory and reach the object store in batches (lib/admin/errorBuffer.ts) — never Neon.
 * The route still filters hard first: size caps, noise that is not ours (extensions, cross-origin "Script error.",
 * ResizeObserver), same-origin only, and a per-instance in-memory limiter (MemoryLimiter, also the first gate of
 * lib/rate-limit.ts).
 */

export const CLIENT_ERROR_MAX_BODY = 16_000;

export interface ClientErrorReport {
  message: string;
  stack: string | null;
  url: string | null;
  kind: string;
  digest: string | null;
}

const NOISE: RegExp[] = [
  /^Script error\.?$/i, // cross-origin script: no details, nothing to fix
  /ResizeObserver loop/i,
  /(?:chrome|moz|safari(?:-web)?|ms-browser)-extension:\/\//i,
  /^Non-Error promise rejection captured/i,
  /instantSearchSDKJSBridgeClearHighlight/i, // in-app browser bridges
  /__gCrWeb|webkit\.messageHandlers/i,
  /Can't find variable: (?:gmo|_AutofillCallbackHandler)/i,
];

function str(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  return s ? s.slice(0, max) : null;
}

/** Validates and truncates a report body; null when it is not a usable report or is known noise. */
export function parseClientError(body: unknown): ClientErrorReport | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  const message = str(b.message, 500);
  if (!message) return null;
  const stack = str(b.stack, 4000);
  const report: ClientErrorReport = {
    message,
    stack,
    url: str(b.url, 500),
    kind: (str(b.kind, 40) ?? "error").replace(/[^a-z0-9_-]/gi, "_"),
    digest: str(b.digest, 64),
  };
  if (NOISE.some((re) => re.test(report.message) || (report.stack ? re.test(report.stack) : false))) return null;
  return report;
}

/**
 * The route an error is grouped under: the first path segment only ("/brands/notion" → "/brands"), so one bug on a
 * template opens one group instead of one per page.
 */
export function routeOf(url: string | null): string {
  if (!url) return "/";
  try {
    const p = new URL(url, "https://patronwire.com").pathname;
    const first = p.split("/").filter(Boolean)[0];
    return first ? `/${first.slice(0, 40)}` : "/";
  } catch {
    return "/";
  }
}

/** Same-origin check from Origin (or Referer) against the Host the request came in on. */
export function sameOrigin(origin: string | null, referer: string | null, host: string | null): boolean {
  const src = origin || referer;
  if (!src || !host) return false;
  try {
    return new URL(src).host.toLowerCase() === host.toLowerCase();
  } catch {
    return false;
  }
}

/** Fixed-window counter per key, in memory (one per function instance). */
export class MemoryLimiter {
  private hits = new Map<string, { n: number; reset: number }>();
  constructor(private limit: number, private windowMs: number, private maxKeys = 5_000) {}

  allow(key: string, now = Date.now()): boolean {
    const h = this.hits.get(key);
    if (!h || h.reset <= now) {
      if (this.hits.size >= this.maxKeys) this.sweep(now);
      this.hits.set(key, { n: 1, reset: now + this.windowMs });
      return true;
    }
    h.n++;
    return h.n <= this.limit;
  }

  /** Milliseconds until `key`'s current window ends; 0 when it has no window or the window is over. */
  retryAfterMs(key: string, now = Date.now()): number {
    const h = this.hits.get(key);
    return h && h.reset > now ? h.reset - now : 0;
  }

  private sweep(now: number) {
    for (const [k, v] of this.hits) if (v.reset <= now) this.hits.delete(k);
    if (this.hits.size >= this.maxKeys) this.hits.clear();
  }
}
