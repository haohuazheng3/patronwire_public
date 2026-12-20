import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { sessionUser } from "@/lib/auth";
import { db, schema } from "@/lib/db";
import { clientIp, memoryAllow } from "@/lib/rate-limit";
import { sameOrigin } from "@/lib/admin/clientErrors";
import { badRequest, json, readJson, serverError, tooMany, zodDetail } from "@/lib/alerts/http";
import { forgetGate, isPushServiceEndpoint } from "@/lib/push/policy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ps = schema.pushSubscriptions;
const Body = z.object({ endpoint: z.string().url().max(2048) });

/**
 * A browser forgetting its own subscription: "Turn off on this device", signing out, the page cleaning up after the
 * member blocked notifications, the service worker after the push service replaced an endpoint it could not report.
 *
 * Signed in: removes that endpoint from the member's devices.
 *
 * Signed out: the one push request that reaches the database without a session — a deliberate exception to "public
 * traffic never touches Neon". It has to exist because every case above also happens with no session left to send:
 * the service worker runs with the app closed (the session cookie holds a token that lives a minute and only an open
 * page renews it), and a sign-out or turn-off whose request was lost is finished on a later page load, signed out by
 * then. Without it the row stays, the alert engine goes on pushing to an endpoint that shows nothing, and the email it
 * sends to a member with no device stays held back. Knowing the endpoint is the proof of owning it: the push service
 * mints it as an unguessable URL and the site never shows it to anyone.
 * It is as small as a database request gets: same-origin only (no other site can spend its visitors' addresses on
 * it), counted in memory first (lib/push/policy.ts forgetGate: per address and per instance), then one DELETE on the
 * endpoint's unique index — no read before it, nothing read back, the same answer whether a row was there or not.
 */
export async function POST(req: Request) {
  // Body first, without Clerk or the database.
  const parsed = Body.safeParse(await readJson(req, 4_000));
  if (!parsed.success) return badRequest(zodDetail(parsed.error));
  const { endpoint } = parsed.data;
  // Only endpoints at a Web Push service are ever stored (subscribe route): anything else has no row to remove.
  if (!isPushServiceEndpoint(endpoint)) return json({ ok: true });
  const u = await sessionUser().catch(() => null);
  if (!u && !sameOrigin(req.headers.get("origin"), req.headers.get("referer"), req.headers.get("host"))) return json({ error: "forbidden" }, 403);
  if (forgetGate(u?.id ?? null, clientIp(req), memoryAllow) === "limited") return tooMany();
  try {
    if (u) {
      const r = await db().delete(ps).where(and(eq(ps.endpoint, endpoint), eq(ps.userId, u.id))).returning({ id: ps.id });
      return json({ ok: true, removed: r.length });
    }
    await db().delete(ps).where(eq(ps.endpoint, endpoint));
    return json({ ok: true });
  } catch (e) {
    return serverError("api/push/unsubscribe", e);
  }
}
