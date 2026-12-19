import { and, eq } from "drizzle-orm";
import { ensureUser, sessionUser, unauthorized } from "@/lib/auth";
import { db, schema } from "@/lib/db";
import { getEntitlements } from "@/lib/entitlements";
import { badRequest, json, notFound, readJson, serverError, zodDetail } from "@/lib/alerts/http";
import { loadRules } from "@/lib/alerts/member";
import { RulePatch, checkRuleForPlan } from "@/lib/alerts/ruleInput";
import { readFilters } from "@/lib/alerts/rules";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const r = schema.alertRules;
type Ctx = { params: Promise<{ id: string }> };

/** Edit a rule: any of name, filters, cadence, paused. Kinds the rule already had may stay after a downgrade. */
export async function PATCH(req: Request, ctx: Ctx) {
  const u = await ensureUser();
  if (!u) return unauthorized();
  const { id } = await ctx.params;
  const parsed = RulePatch.safeParse(await readJson(req, 16_000));
  if (!parsed.success) return badRequest(zodDetail(parsed.error));
  try {
    const d = db();
    const [cur] = await d.select().from(r).where(and(eq(r.id, id), eq(r.userId, u.id), eq(r.active, true))).limit(1);
    if (!cur) return notFound();
    const ent = await getEntitlements(u.id);
    const p = parsed.data;
    const before = readFilters(cur.filters);
    const check = checkRuleForPlan(ent.plan, p.filters ?? before, p.cadence ?? (cur.cadence as "instant" | "daily" | "weekly"), before.kinds);
    if (!check.ok) return badRequest(check.detail);
    await d
      .update(r)
      .set({
        ...(p.name !== undefined ? { name: p.name } : {}),
        ...(p.filters !== undefined ? { filters: { ...check.filters } } : {}),
        ...(p.cadence !== undefined ? { cadence: check.cadence } : {}),
        ...(p.paused !== undefined ? { paused: p.paused } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(r.id, id), eq(r.userId, u.id)));
    // Pausing or resuming changes which rules are in force within the limit: send the whole list back.
    const rules = await loadRules(u.id, ent);
    return json({ ok: true, rule: rules.find((x) => x.id === id) ?? null, rules, effectiveCadence: check.effectiveCadence });
  } catch (e) {
    return serverError("api/rules PATCH", e);
  }
}

export async function DELETE(_req: Request, ctx: Ctx) {
  const u = await sessionUser();
  if (!u) return unauthorized();
  const { id } = await ctx.params;
  try {
    const gone = await db().delete(r).where(and(eq(r.id, id), eq(r.userId, u.id))).returning({ id: r.id });
    if (gone.length === 0) return notFound();
    const ent = await getEntitlements(u.id);
    const rules = await loadRules(u.id, ent);
    return json({ ok: true, rules, used: rules.length });
  } catch (e) {
    return serverError("api/rules DELETE", e);
  }
}
