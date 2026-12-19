/**
 * Validation of rule create / edit bodies against the member's plan: kinds above the plan are refused (the builder
 * shows them locked). The cadence is stored as asked — the engine caps it by plan at send time (lib/plans.ts
 * effectiveCadence), so a rule set to instant during the trial goes back to instant after an upgrade.
 */
import { z } from "zod";
import { EVENT_KINDS } from "@/lib/intel/taxonomy";
import { PLANS, effectiveCadence, type Cadence, type PlanId } from "@/lib/plans";
import { RuleFiltersSchema, kindAllowed, parseFilters, type RuleFilters } from "./rules";

export const RuleBody = z.object({
  name: z.string().trim().min(1, "give the rule a name").max(80),
  filters: RuleFiltersSchema,
  cadence: z.enum(["instant", "daily", "weekly"]).default("instant"),
  paused: z.boolean().optional(),
});

/** Edits: every field optional and without defaults (a default would overwrite what the member did not touch). */
export const RulePatch = z
  .object({
    name: z.string().trim().min(1, "give the rule a name").max(80),
    filters: RuleFiltersSchema,
    cadence: z.enum(["instant", "daily", "weekly"]),
    paused: z.boolean(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, "nothing to change");

export type RuleCheck = { ok: true; filters: RuleFilters; cadence: Cadence; effectiveCadence: Cadence } | { ok: false; detail: string };

/** `keep`: kinds the rule already had (a rule made during the trial may keep them; they wait for an upgrade). */
export function checkRuleForPlan(plan: PlanId, filters: unknown, cadence: Cadence, keep: readonly string[] = []): RuleCheck {
  let f: RuleFilters;
  try {
    f = parseFilters(filters);
  } catch {
    return { ok: false, detail: "filters: invalid" };
  }
  const locked = f.kinds.filter((k) => !kindAllowed(plan, k) && !keep.includes(k));
  if (locked.length) {
    const k = EVENT_KINDS.find((x) => x.id === locked[0])!;
    return { ok: false, detail: `“${k.name}” alerts need the ${PLANS[k.minPlan].name} plan` };
  }
  return { ok: true, filters: f, cadence, effectiveCadence: effectiveCadence(plan, "rule", cadence) };
}
