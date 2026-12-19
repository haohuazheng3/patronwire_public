import { ensureUser, unauthorized } from "@/lib/auth";
import { rateLimit } from "@/lib/rate-limit";
import { json, readJson, serverError } from "@/lib/alerts/http";
import { deviceLabel } from "@/lib/push/platform";
import { publicPushError } from "@/lib/push/policy";
import { testPayload } from "@/lib/push/payload";
import { enabledSubscriptionsForUser, pushConfigured, sendPushToRows } from "@/lib/push/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 0–8 whole seconds; anything else is no wait. */
function testDelaySec(v: unknown): number {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(8, Math.max(0, n)) : 0;
}

/**
 * "Send a test" in Settings and on /install. Every enabled device gets its own banner naming the device and the send
 * time, through the push services exactly like a real alert. An iPhone shows no banner while the Home Screen app is
 * in front, so the page may ask for a few seconds' wait (delaySec) to lock the phone first; the wait is on the server
 * because an app in the background gets no timers. A failure is reported by its class only (publicPushError), never
 * with the push service's raw answer.
 */
export async function POST(req: Request) {
  // Cheap checks first: the session (no database when signed out), push configured, the body.
  const u = await ensureUser();
  if (!u) return unauthorized();
  if (!pushConfigured()) return json({ error: "push_not_configured" }, 503);
  const body = (await readJson(req, 1_000)) as { delaySec?: unknown } | null;
  const delaySec = testDelaySec(body?.delaySec);
  if (!(await rateLimit(`push-test:${u.id}`, 10, 3_600_000))) return json({ error: "rate_limited", detail: "Too many tests — try again in an hour." }, 429);
  try {
    const rows = await enabledSubscriptionsForUser(u.id);
    if (rows.length === 0) return json({ error: "no_devices", detail: "No device has notifications on." }, 400);
    if (delaySec) await new Promise((r) => setTimeout(r, delaySec * 1000));
    const now = new Date();
    const results = await Promise.all(
      rows.map(async (row) => {
        const device = deviceLabel(row);
        const r = await sendPushToRows([row], testPayload({ device, now }), { ttlSec: 60, source: "web" });
        return { id: row.id, device, ok: r.sent === 1, disabled: r.disabled === 1, error: r.sent === 1 ? null : publicPushError(r.errors[0]) };
      }),
    );
    const sent = results.filter((r) => r.ok).length;
    return json({ sent, failed: results.length - sent, disabled: results.filter((r) => r.disabled).length, sentAt: now.toISOString(), devices: results });
  } catch (e) {
    return serverError("api/push/test", e);
  }
}
