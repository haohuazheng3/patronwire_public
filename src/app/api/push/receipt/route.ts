import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { db, hasDatabase, schema } from "@/lib/db";
import { env } from "@/lib/env";
import { logOps } from "@/lib/ops";
import { memoryAllow } from "@/lib/rate-limit";
import { readJson } from "@/lib/alerts/http";
import { RECEIPT_MAX_AGE_MS, companionSeen, readReceipt, receivedAt } from "@/lib/push/receipt";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ps = schema.pushSubscriptions;
const n = schema.notifications;
const done = () => new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
/**
 * Receipts one device may bring to the database per hour, counted in memory. A device gets at most a few pushes an
 * hour (alerts are capped, plus a digest and "Send a test"), each worth two posts; a flush of held receipts adds
 * twenty at most.
 */
const PER_DEVICE_PER_HOUR = 120;

/**
 * A device saying it received a push (public/sw.js). Body: { r: token, at?: ms, sv?: worker version }. The token was
 * signed when the push was sent (lib/push/receipt.ts) and names the subscription and the matches it carried. Marks
 * the device's last_delivered_at (which tells a sleeping phone from a live one: lib/push/platform.ts phonesQuiet) and
 * the push notifications of those matches as delivered. A body with `seen` is a declarative companion's report: logged
 * only. Always answers 204, quickly: WebKit stops a push handler after about 10 seconds.
 *
 * This route writes Neon without a session, on purpose and only for a token we signed. It cannot ask for a session:
 * the service worker posts a receipt when a push arrives, with the app closed, and the session cookie is a token that
 * lives a minute and is renewed only by an open page — requiring it would drop the very receipts that tell a
 * sleeping phone from a live one. The token is the credential instead: an HMAC over the device row, the matches and
 * the send time, issued only inside a push the hourly cycle sent to a member's device, good for 24 hours. So the
 * request is one we caused, it arrives while the cycle has the database awake anyway (a held receipt comes with the
 * next push or when the member opens the app), and nothing a visitor can make up gets past the signature check, which
 * runs before anything touches Neon. What a holder of a real token could still do is replay it: each token is taken
 * to the database once per instance, and each device has an hourly allowance, both counted in memory.
 */
export async function POST(req: Request) {
  if (!hasDatabase()) return done();
  const body = (await readJson(req, 4_000)) as { r?: unknown; at?: unknown; sv?: unknown; seen?: unknown } | null;
  const rec = readReceipt(body?.r, env.vapidPrivateKey());
  if (!rec) return done();
  const seen = companionSeen(body?.seen);
  // One banner's token legitimately arrives twice: as the receipt and as its companion's report. Each once.
  const once = `push-receipt:${seen ? "seen" : "got"}:${String(body?.r).slice(-22)}`;
  if (!memoryAllow(`push-receipt:${rec.subscriptionId}`, PER_DEVICE_PER_HOUR, 3_600_000) || !memoryAllow(once, 1, RECEIPT_MAX_AGE_MS)) return done();
  const sv = typeof body?.sv === "string" ? body.sv.slice(0, 24) : null;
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
