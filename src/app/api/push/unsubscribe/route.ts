import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { sessionUser } from "@/lib/auth";
import { db, schema } from "@/lib/db";
import { clientIp } from "@/lib/rate-limit";
import { MemoryLimiter } from "@/lib/admin/clientErrors";
import { badRequest, json, readJson, serverError, tooMany, zodDetail } from "@/lib/alerts/http";
import { isPushServiceEndpoint } from "@/lib/push/policy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ps = schema.pushSubscriptions;
const Body = z.object({ endpoint: z.string().url().max(2048) });
/** In memory: a malformed or over-limit request answers before anything touches Neon. */
const limiter = new MemoryLimiter(60, 3_600_000);

/**
 * A browser forgetting its own subscription ("Turn off on this device", or the page cleaning up after the member
 * blocked notifications). Signed in: removes that endpoint from the member's devices. Signed out (the page outlived
 * the session): the endpoint itself is the proof — only its holder knows it — so the row is removed too.
 */
export async function POST(req: Request) {
  // Body and limit first, both without the database.
  const parsed = Body.safeParse(await readJson(req, 4_000));
  if (!parsed.success) return badRequest(zodDetail(parsed.error));
  if (!limiter.allow(`push-unsub:${clientIp(req)}`)) return tooMany();
  // Only endpoints at a Web Push service are ever stored (subscribe route): anything else has no row to remove.
  if (!isPushServiceEndpoint(parsed.data.endpoint)) return json({ ok: true, removed: 0 });
  try {
    const u = await sessionUser().catch(() => null);
    const where = u ? and(eq(ps.endpoint, parsed.data.endpoint), eq(ps.userId, u.id)) : eq(ps.endpoint, parsed.data.endpoint);
    const r = await db().delete(ps).where(where).returning({ id: ps.id });
    return json({ ok: true, removed: r.length });
  } catch (e) {
    return serverError("api/push/unsubscribe", e);
  }
}
