import { and, eq } from "drizzle-orm";
import { ensureUser, unauthorized } from "@/lib/auth";
import { db, schema } from "@/lib/db";
import { env } from "@/lib/env";
import { getEntitlements } from "@/lib/entitlements";
import { PLANS } from "@/lib/plans";
import { rateLimit } from "@/lib/rate-limit";
import { badRequest, json, limitReached, notFound, serverError, tooMany } from "@/lib/alerts/http";
import { checkWebhookUrl, webhookBody } from "@/lib/alerts/webhook";
import { sendWebhook } from "@/lib/alerts/webhookSend";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 15;

const r = schema.alertRules;
type Ctx = { params: Promise<{ id: string }> };

/**
 * Posts a test message to a rule's webhook and says what the other side answered:
 * {ok, status, error} with the remote HTTP status (null when nothing answered). The request goes through the same
 * path as an alert (webhookSend.ts sendWebhook: public addresses only, pinned connection, no redirects, 5 s), and
 * only to the URL saved on the member's own rule, never to one in the request.
 * 402 {error:"limit", feature:"webhooks"} when the plan has no webhooks; 400 when the rule has none; 429 past ten
 * tests an hour (each one is a request our servers make to a host the member chose).
 */
export async function POST(_req: Request, ctx: Ctx) {
  const u = await ensureUser();
  if (!u) return unauthorized();
  const { id } = await ctx.params;
  try {
    const [rule] = await db().select({ id: r.id, name: r.name, webhookUrl: r.webhookUrl, channels: r.channels }).from(r).where(and(eq(r.id, id), eq(r.userId, u.id), eq(r.active, true))).limit(1);
    if (!rule) return notFound();
    const ent = await getEntitlements(u.id);
    if (!PLANS[ent.plan].limits.webhooks) return limitReached(0, 0, ent.plan, "webhooks");
    if (!rule.webhookUrl || !rule.channels.includes("webhook")) return badRequest("this rule has no webhook");
    const check = checkWebhookUrl(rule.webhookUrl);
    if (!check.ok) return badRequest(check.detail);
    if (!(await rateLimit(`webhook-test:${u.id}`, 10, 3_600_000))) return tooMany();
    const result = await sendWebhook(
      rule.webhookUrl,
      webhookBody(check.kind, { rule: { id: rule.id, name: rule.name }, alerts: [], more: 0, site: env.siteUrl(), sentAt: new Date().toISOString(), test: true }),
    );
    return json({ ok: result.ok, status: result.status, error: result.error, ms: result.ms });
  } catch (e) {
    return serverError("api/rules webhook-test POST", e);
  }
}
