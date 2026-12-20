/**
 * Response helpers for the member APIs (the API contract): JSON, `cache-control: private, no-store`,
 * 400 {error:"bad_request", detail}, 402 {error:"limit", limit, used, plan, feature?}, 404, 429.
 */
import type { PlanId } from "@/lib/plans";
import { bufferError } from "@/lib/admin/errorBuffer";
import { errorMessage } from "@/lib/errors";

export const NO_STORE = { "cache-control": "private, no-store" } as const;

export function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return Response.json(data, { status, headers: { ...NO_STORE, ...headers } });
}

export function badRequest(detail: string): Response {
  return json({ error: "bad_request", detail }, 400);
}

/**
 * 402: the plan's limit is reached. `feature` names a limit that is a plan feature rather than a count of things
 * ("exports", "webhooks"), so the dashboard can say which plan has it instead of "0/0".
 */
export function limitReached(limit: number, used: number, plan: PlanId, feature?: "exports" | "webhooks"): Response {
  return json({ error: "limit", limit, used, plan, ...(feature ? { feature } : {}) }, 402);
}

export function notFound(): Response {
  return json({ error: "not_found" }, 404);
}

export function tooMany(): Response {
  return json({ error: "rate_limited" }, 429, { "retry-after": "60" });
}

export function serverError(route: string, e: unknown): Promise<Response> {
  // Buffered (object store, never Neon): IP-limited routes like push receipts reach this without a session.
  return bufferError({ source: "server", message: `${route}: ${errorMessage(e)}`, route })
    .catch(() => undefined)
    .then(() => json({ error: "server_error" }, 500));
}

/** The request body as JSON, or null (malformed, too large, wrong type). */
export async function readJson(req: Request, maxBytes = 32_000): Promise<unknown> {
  try {
    const text = await req.text();
    if (!text || text.length > maxBytes) return null;
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** First zod issue as one line: "filters.kinds: Invalid option". */
export function zodDetail(err: { issues: { path: PropertyKey[]; message: string }[] }): string {
  const i = err.issues[0];
  if (!i) return "invalid";
  return `${i.path.map(String).join(".") || "body"}: ${i.message}`.slice(0, 200);
}

/** Random text id for rules, deals and profiles (22 url-safe chars). */
export function newId(prefix: string): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return `${prefix}_${Buffer.from(bytes).toString("base64url")}`;
}
