import { sql } from "drizzle-orm";
import { db, hasDatabase, schema } from "./db";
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

/**
 * Fixed-window limiter in Postgres (no extra service), behind the in-memory gate above. Returns true when allowed.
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

export function clientIp(req: Request): string {
  return (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || req.headers.get("x-real-ip") || "unknown";
}
