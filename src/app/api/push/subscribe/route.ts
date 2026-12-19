import { randomUUID } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { ensureUser, sessionUser, unauthorized } from "@/lib/auth";
import { db, schema } from "@/lib/db";
import { logOps } from "@/lib/ops";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import { MemoryLimiter } from "@/lib/admin/clientErrors";
import { badRequest, json, readJson, serverError, tooMany, zodDetail } from "@/lib/alerts/http";
import { toDeviceView } from "@/lib/alerts/member";
import { decideSubscribeWrite, isPushServiceEndpoint } from "@/lib/push/policy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ps = schema.pushSubscriptions;
/** https at a known Web Push service only (lib/push/policy.ts isPushServiceEndpoint): never an arbitrary host. */
const Endpoint = z.string().url().max(2048).refine(isPushServiceEndpoint, "not a Web Push service endpoint");
/** Signed-out rotation reports (the service worker has no session): limited in memory, so they cost Neon no write. */
const anonLimiter = new MemoryLimiter(60, 3_600_000);

const Body = z.object({
  endpoint: Endpoint,
  keys: z.object({ p256dh: z.string().min(80).max(200), auth: z.string().min(16).max(64) }),
  platform: z.enum(["ios", "android", "desktop", "unknown"]).default("unknown"),
  standalone: z.boolean().default(false),
  userAgent: z.string().max(300).optional(),
  /** The endpoint this browser had before the push service rotated it (pushsubscriptionchange). */
  oldEndpoint: Endpoint.optional(),
  expirationTime: z.number().int().positive().nullable().optional(),
  appServerKey: z.string().min(80).max(100).optional(),
});

/** The signed-in member's devices (enabled, and those switched off in the last 30 days). */
export async function GET() {
  const u = await sessionUser();
  if (!u) return unauthorized();
  try {
    const rows = await db()
      .select()
      .from(ps)
      .where(and(eq(ps.userId, u.id), sql`(${ps.disabledAt} is null or ${ps.disabledAt} > now() - interval '30 days')`))
      .orderBy(desc(ps.createdAt))
      .limit(30);
    return json({ devices: rows.map(toDeviceView) });
  } catch (e) {
    return serverError("api/push/subscribe GET", e);
  }
}

/**
 * Save (or re-link) a browser's push subscription (docs/contracts.md).
 *  - Signed in: upsert for this member. An endpoint that belongs to another account answers 409 {code:"owned"}; the
 *    page then unsubscribes and subscribes again, which mints a fresh endpoint.
 *  - No session but `oldEndpoint` names a row we have: the service worker reporting a rotation (it has no cookies).
 *    Knowing the old endpoint proves ownership, so that row is rewritten in place.
 *  - No session and no `oldEndpoint`: 401 before anything touches Neon (PwaBoot runs on public pages, so a browser
 *    whose session ended must not wake the database).
 * The service worker does not know the device (it sends platform "unknown"): the row keeps the platform, standalone
 * flag and user agent it had, which the alert engine's channel choice depends on.
 */
export async function POST(req: Request) {
  // Cheap checks first, no database: the body, then the Clerk session (ensureUser writes only for a signed-in member).
  const parsed = Body.safeParse(await readJson(req));
  const u = await ensureUser();
  const rotation = parsed.success && parsed.data.oldEndpoint && parsed.data.oldEndpoint !== parsed.data.endpoint ? parsed.data.oldEndpoint : null;
  if (!u) {
    if (!rotation) return unauthorized();
    if (!anonLimiter.allow(`push-ip:${clientIp(req)}`)) return tooMany();
  }
  if (!parsed.success) return badRequest(zodDetail(parsed.error));
  if (u && !(await rateLimit(`push:${u.id}`, 30, 3_600_000))) return tooMany();
  const b = parsed.data;
  try {
    const d = db();
    const now = new Date();
    const oldEndpoint = rotation;
    const [existing, oldRow] = await Promise.all([
      d.select({ id: ps.id, userId: ps.userId }).from(ps).where(eq(ps.endpoint, b.endpoint)).limit(1).then((r) => r[0] ?? null),
      oldEndpoint
        ? d.select({ id: ps.id, userId: ps.userId, platform: ps.platform, standalone: ps.standalone, userAgent: ps.userAgent }).from(ps).where(eq(ps.endpoint, oldEndpoint)).limit(1).then((r) => r[0] ?? null)
        : Promise.resolve(null),
    ]);
    const decision = decideSubscribeWrite({ sessionUserId: u?.id ?? null, existingUserId: existing?.userId ?? null, oldRowUserId: oldRow?.userId ?? null });
    if (decision.kind === "unauthorized") return unauthorized();
    if (decision.kind === "conflict") return json({ error: "owned", code: "owned" }, 409);

    // What the device is: from the page; from the old row when the service worker reports a rotation ("unknown");
    // left as stored when neither knows.
    const device =
      b.platform !== "unknown" ? { platform: b.platform, standalone: b.standalone, userAgent: b.userAgent ?? null }
      : oldRow ? { platform: oldRow.platform, standalone: oldRow.standalone, userAgent: oldRow.userAgent }
      : null;
    const fields = {
      p256dh: b.keys.p256dh, auth: b.keys.auth, ...(device ?? {}),
      lastSeenAt: now, disabledAt: null, lastError: null, failCount: 0,
      expirationTime: b.expirationTime ? new Date(b.expirationTime) : null, appServerKey: b.appServerKey ?? null,
    };
    // A rotation with no clash on the new endpoint: rewrite the old row so its id and history survive.
    if (oldRow && !existing && !decision.dropOld) {
      await d.update(ps).set({ ...fields, endpoint: b.endpoint, userId: decision.userId }).where(eq(ps.id, oldRow.id));
      await logOps("web", "info", "push endpoint rotated", { subscriptionId: oldRow.id, platform: device?.platform ?? b.platform, viaSession: Boolean(u) });
      return json({ id: oldRow.id, rotated: true });
    }
    if (oldRow && (existing || decision.dropOld)) await d.delete(ps).where(eq(ps.id, oldRow.id));
    const id = randomUUID();
    const rows = await d
      .insert(ps)
      .values({ id, userId: decision.userId, endpoint: b.endpoint, createdAt: now, platform: b.platform, standalone: b.standalone, userAgent: b.userAgent ?? null, ...fields })
      .onConflictDoUpdate({ target: ps.endpoint, set: { ...fields, userId: decision.userId } })
      .returning({ id: ps.id });
    if (!existing) await logOps("web", "info", "push device added", { platform: device?.platform ?? b.platform, standalone: device?.standalone ?? b.standalone });
    return json({ id: rows[0]?.id ?? id, rotated: Boolean(oldRow) });
  } catch (e) {
    return serverError("api/push/subscribe POST", e);
  }
}

const Del = z.object({ endpoint: z.string().max(2048).optional(), id: z.string().max(64).optional() }).refine((v) => v.endpoint || v.id, "endpoint or id");

/** "Remove" on the device list. */
export async function DELETE(req: Request) {
  const u = await sessionUser();
  if (!u) return unauthorized();
  const parsed = Del.safeParse(await readJson(req));
  if (!parsed.success) return badRequest(zodDetail(parsed.error));
  const { endpoint, id } = parsed.data;
  try {
    const where = id ? and(eq(ps.userId, u.id), eq(ps.id, id)) : and(eq(ps.userId, u.id), eq(ps.endpoint, endpoint!));
    const r = await db().delete(ps).where(where).returning({ id: ps.id });
    return json({ ok: true, removed: r.length });
  } catch (e) {
    return serverError("api/push/subscribe DELETE", e);
  }
}
