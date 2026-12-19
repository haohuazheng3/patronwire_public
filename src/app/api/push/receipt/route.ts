import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { db, hasDatabase, schema } from "@/lib/db";
import { env } from "@/lib/env";
import { logOps } from "@/lib/ops";
import { MemoryLimiter } from "@/lib/admin/clientErrors";
import { readJson } from "@/lib/alerts/http";
import { companionSeen, readReceipt, receivedAt } from "@/lib/push/receipt";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ps = schema.pushSubscriptions;
const n = schema.notifications;
const done = () => new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
/** Per device, in memory: a receipt is already signed by us, so this only bounds replays (no Neon write per request). */
const limiter = new MemoryLimiter(600, 3_600_000);

/**
 * A device saying it received a push (public/sw.js). Body: { r: token, at?: ms, sv?: worker version }. The token was
 * signed when the push was sent (lib/push/receipt.ts) and names the subscription and the matches it carried. Marks
 * the device's last_delivered_at (which tells a sleeping phone from a live one: lib/push/platform.ts phonesQuiet) and
 * the push notifications of those matches as delivered. A body with `seen` is a declarative companion's report: logged
 * only. Always answers 204, quickly: WebKit stops a push handler after about 10 seconds.
 *
 * The token's signature is checked before anything touches Neon: this route is public, and a request that does not
 * carry a receipt we signed must cost no database write (a stray POST every few minutes would otherwise keep the
 * compute awake all month).
 */
export async function POST(req: Request) {
  if (!hasDatabase()) return done();
  const body = (await readJson(req, 4_000)) as { r?: unknown; at?: unknown; sv?: unknown; seen?: unknown } | null;
  const rec = readReceipt(body?.r, env.vapidPrivateKey());
  if (!rec) return done();
  if (!limiter.allow(rec.subscriptionId)) return done();
  const sv = typeof body?.sv === "string" ? body.sv.slice(0, 24) : null;
  const seen = companionSeen(body?.seen);
  if (seen) {
    await logOps("web", "debug", "push companion report", { subscriptionId: rec.subscriptionId, ...seen, sv }).catch(() => undefined);
    return done();
  }
  const d = db();
  const now = Date.now();
  const got = receivedAt(body?.at, rec.sentAt, now);
  const when = new Date(got.at);
  const dev = await d
    .update(ps)
    .set({ lastDeliveredAt: sql`greatest(coalesce(${ps.lastDeliveredAt}, ${when}), ${when})` })
    .where(eq(ps.id, rec.subscriptionId))
    .returning({ userId: ps.userId })
    .then((r) => r[0] ?? null, () => null);
  if (got.late) {
    await logOps("web", "debug", "push receipt reported late", { subscriptionId: rec.subscriptionId, lateSec: Math.round((now - got.at) / 1000), sv }).catch(() => undefined);
  }
  if (dev && rec.ids.length) {
    await d
      .update(n)
      .set({ deliveredAt: when })
      .where(and(eq(n.userId, dev.userId), inArray(n.matchId, rec.ids), eq(n.channel, "push"), isNull(n.deliveredAt)))
      .catch(() => undefined);
  }
  return done();
}
