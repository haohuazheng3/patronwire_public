import { and, count, eq } from "drizzle-orm";
import { ensureUser, sessionUser, unauthorized } from "@/lib/auth";
import { db, schema } from "@/lib/db";
import { getEntitlements } from "@/lib/entitlements";
import { PLANS } from "@/lib/plans";
import { rateLimit } from "@/lib/rate-limit";
import { badRequest, json, limitReached, newId, readJson, serverError, tooMany, zodDetail } from "@/lib/alerts/http";
import { loadRules, ruleWebhookView } from "@/lib/alerts/member";
import { RuleBody, channelsWith, checkRuleForPlan, checkRuleWebhook } from "@/lib/alerts/ruleInput";
import { finiteOrNull } from "@/lib/alerts/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const r = schema.alertRules;

/** The member's rules with which ones are in force under the current plan, and used / limit. */
export async function GET() {
  const u = await sessionUser();
  if (!u) return unauthorized();
  try {
    const ent = await getEntitlements(u.id);
    const rules = await loadRules(u.id, ent);
    return json({ rules, used: rules.length, limit: finiteOrNull(PLANS[ent.plan].limits.rules), plan: ent.plan });
  } catch (e) {
    return serverError("api/rules GET", e);
  }
}

/**
 * Create a rule. 402 {error:"limit"} past the plan's rule limit, and with feature:"webhooks" for a webhook URL on a
 * plan without webhooks; 400 for kinds above the plan or a webhook URL that is not allowed.
 */
export async function POST(req: Request) {
  const u = await ensureUser();
  if (!u) return unauthorized();
  if (!(await rateLimit(`rules:${u.id}`, 60, 3_600_000))) return tooMany();
  const parsed = RuleBody.safeParse(await readJson(req, 16_000));
  if (!parsed.success) return badRequest(zodDetail(parsed.error));
  try {
    const d = db();
    const [ent, [used]] = await Promise.all([getEntitlements(u.id), d.select({ n: count() }).from(r).where(and(eq(r.userId, u.id), eq(r.active, true)))]);
    const limit = PLANS[ent.plan].limits.rules;
    const n = Number(used?.n ?? 0);
    if (n >= limit) return limitReached(limit, n, ent.plan);
    const check = checkRuleForPlan(ent.plan, parsed.data.filters, parsed.data.cadence);
    if (!check.ok) return badRequest(check.detail);
    const hook = checkRuleWebhook(ent.plan, parsed.data.webhookUrl);
    if (!hook.ok) return hook.reason === "plan" ? limitReached(0, 0, ent.plan, "webhooks") : badRequest(hook.detail);
    const webhookUrl = hook.change?.webhookUrl ?? null;
    const now = new Date();
    const [row] = await d
      .insert(r)
      .values({
        id: newId("rl"), userId: u.id, name: parsed.data.name, filters: { ...check.filters }, cadence: check.cadence, paused: parsed.data.paused ?? false,
        channels: channelsWith(["push", "email"], webhookUrl !== null), webhookUrl, createdAt: now, updatedAt: now,
      })
      .returning();
    return json({
      ok: true,
      rule: {
        id: row.id, name: row.name, filters: check.filters, cadence: check.cadence, paused: row.paused, effective: !row.paused, lastMatchedAt: null, createdAt: row.createdAt.toISOString(),
        webhook: ruleWebhookView(row, ent.plan, null),
      },
      effectiveCadence: check.effectiveCadence,
      used: n + 1,
      limit: finiteOrNull(limit),
    });
  } catch (e) {
    return serverError("api/rules POST", e);
  }
}
