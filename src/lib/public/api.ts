/**
 * Response helpers for the public-site JSON APIs (shapes from docs/contracts.md): private no-store for anything
 * per-user, 400/401/402 bodies in the shared format, and a guard that turns a missing database into a clean 503.
 */
import { hasDatabase } from "@/lib/db";
import { bufferError } from "@/lib/admin/errorBuffer";
import { errorMessage } from "@/lib/errors";
import type { PlanId } from "@/lib/plans";

export const PRIVATE_HEADERS = { "cache-control": "private, no-store" } as const;

export function privateJson(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: PRIVATE_HEADERS });
}

export function badRequest(detail: string): Response {
  return privateJson({ error: "bad_request", detail }, 400);
}

export function limitReached(limit: number, used: number, plan: PlanId, extra: Record<string, unknown> = {}): Response {
  return privateJson({ error: "limit", limit: Number.isFinite(limit) ? limit : null, used, plan, ...extra }, 402);
}

export function notFoundJson(): Response {
  return privateJson({ error: "not_found" }, 404);
}

export function unavailable(): Response {
  return privateJson({ error: "unavailable" }, 503);
}

/**
 * Run a signed-in handler; unexpected failures are recorded in the error inbox and answered with 500.
 * Handlers check the Clerk session first (auth(): no network, no database) so visitors never wake Neon, and failures
 * go through the object-store error buffer (never Neon), since anonymous requests can reach this path too.
 */
export async function guarded(route: string, fn: () => Promise<Response>): Promise<Response> {
  try {
    return await fn();
  } catch (e) {
    await bufferError({ source: "server", message: `${route}: ${errorMessage(e)}`, route });
    return privateJson({ error: "server_error" }, 500);
  }
}

export function forbidden(detail: string): Response {
  return privateJson({ error: "forbidden", detail }, 403);
}

function hostOfUrl(u: string): string | null {
  try {
    return new URL(u).host.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Whether a request is the site's own fetch() rather than a cross-site navigation or embed. For GET routes with a
 * side effect (a Free brand-profile view is metered on first open): Clerk's session cookie is SameSite=Lax, so a
 * link or `location = …` on another site would otherwise spend the visitor's quota. Sec-Fetch-Site decides when the
 * browser sends it (every current browser does); otherwise the Origin, then the Referer host must be this host
 * (Referrer-Policy is strict-origin-when-cross-origin, so same-origin fetches carry it). Neither → not same-origin.
 */
export function sameOriginFetch(req: Request): boolean {
  const site = req.headers.get("sec-fetch-site");
  if (site) return site.toLowerCase() === "same-origin";
  const self = hostOfUrl(req.url);
  if (!self) return false;
  const origin = req.headers.get("origin");
  if (origin && origin !== "null") return hostOfUrl(origin) === self;
  const referer = req.headers.get("referer");
  return referer ? hostOfUrl(referer) === self : false;
}

/** 503 when the database is not configured (local builds, previews without DATABASE_URL). */
export function dbMissing(): Response | null {
  return hasDatabase() ? null : unavailable();
}

const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,118}[a-z0-9])?$/;
export function slugOk(s: string): boolean {
  return SLUG_RE.test(s);
}
