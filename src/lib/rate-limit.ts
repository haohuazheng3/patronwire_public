import { sql } from "drizzle-orm";
import { db, hasDatabase, schema } from "./db";
import { errorMessage } from "./errors";
import { bufferError } from "./admin/errorBuffer";
import { MemoryLimiter } from "./admin/clientErrors";

/** One in-memory limiter per (limit, window) pair used by callers; each keeps at most 5,000 keys. */
const local = new Map<string, MemoryLimiter>();

/**
 * The in-memory first gate: false once this instance alone has seen more than `limit` hits for `key` inside the
 * window. The shared Postgres count can only be higher, so such a request would be refused anyway — refusing it here
 * means a rejected or over-limit request never writes (or wakes) Neon. (Windows are not aligned with the database's,
 * so near a reset this can refuse for up to one extra window: fine for abuse limits.)
 */
export function memoryAllow(key: string, limit: number, windowMs: number, now = Date.now()): boolean {
  const id = `${limit}:${windowMs}`;
  let lim = local.get(id);
  if (!lim) local.set(id, (lim = new MemoryLimiter(limit, windowMs)));
  return lim.allow(key, now);
}

/** Whole seconds until `key` may try again under the in-memory gate (for Retry-After); at least 1. */
export function memoryRetryAfterSec(key: string, limit: number, windowMs: number, now = Date.now()): number {
  const ms = local.get(`${limit}:${windowMs}`)?.retryAfterMs(key, now) ?? 0;
  return Math.max(1, Math.ceil(ms / 1000));
}

/**
 * Fixed-window limiter in Postgres (no extra service), behind the in-memory gate above. Returns true when allowed.
 * Throws when the database cannot count: a caller must not read that as "allowed" (see rateLimitStrict).
 * Member routes use it per account; the anonymous forms that must store something anyway (contact, removal requests,
 * admin sign-in) per IP — there, only requests the memory gate lets through cost one upsert.
 */
export async function rateLimit(key: string, limit: number, windowMs: number): Promise<boolean> {
  if (!memoryAllow(key, limit, windowMs)) return false;
  if (!hasDatabase()) return true;
  const now = new Date();
  const resetAt = new Date(now.getTime() + windowMs);
  const rows = await db()
    .insert(schema.rateLimits)
    .values({ key, count: 1, resetAt })
    .onConflictDoUpdate({
      target: schema.rateLimits.key,
      set: {
        count: sql`CASE WHEN ${schema.rateLimits.resetAt} < ${now} THEN 1 ELSE ${schema.rateLimits.count} + 1 END`,
        resetAt: sql`CASE WHEN ${schema.rateLimits.resetAt} < ${now} THEN ${resetAt} ELSE ${schema.rateLimits.resetAt} END`,
      },
    })
    .returning({ count: schema.rateLimits.count });
  return (rows[0]?.count ?? 0) <= limit;
}

export type RateVerdict = "ok" | "limited" | "unavailable";

/**
 * rateLimit for the routes anyone can reach without an account (contact, removal requests, admin sign-in): never
 * throws, and a limiter that cannot count answers "unavailable" — the route refuses with 503 — instead of letting
 * the request through. Failing open there would turn a database hiccup into an unmetered write path (or unmetered
 * password guesses across instances: the in-memory gate only counts what one instance has seen). The failure goes to
 * the buffered error inbox, never straight to the database: the caller is anonymous traffic.
 */
export async function rateLimitStrict(key: string, limit: number, windowMs: number): Promise<RateVerdict> {
  try {
    return (await rateLimit(key, limit, windowMs)) ? "ok" : "limited";
  } catch (e) {
    await bufferError({ source: "server", message: `rate limiter unavailable: ${errorMessage(e)}`, route: "rate-limit", sample: { limiter: key.split(":")[0] } });
    return "unavailable";
  }
}

export function clientIp(req: Request): string {
  return (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || req.headers.get("x-real-ip") || "unknown";
}
