/**
 * Validation of rule create / edit bodies against the member's plan: kinds above the plan are refused (the builder
 * shows them locked). The cadence is stored as asked — the engine caps it by plan at send time (lib/plans.ts
 * effectiveCadence), so a rule set to instant during the trial goes back to instant after an upgrade.
 *
 * A webhook is different: it can only be set on a plan that has webhooks (it holds a member's URL that our servers
 * will request). One that was set stays on the rule through a downgrade and is not delivered to meanwhile
 * (webhookSend.ts checks the plan at send time); removing it is allowed on any plan.
 */
import { z } from "zod";
import { EVENT_KINDS } from "@/lib/intel/taxonomy";
import { PLANS, effectiveCadence, type Cadence, type PlanId } from "@/lib/plans";
import { RuleFiltersSchema, kindAllowed, parseFilters, type RuleFilters } from "./rules";
import { checkWebhookUrl } from "./webhook";

/**
 * A URL turns webhook delivery on for the rule (Slack, Discord or any https endpoint), null turns it off, absent
 * leaves it as it is. The limit here only bounds the body; the real rules are checkWebhookUrl's.
 */
const WebhookField = z.string().max(2_000).nullable().optional();

export const RuleBody = z.object({
  name: z.string().trim().min(1, "give the rule a name").max(80),
  filters: RuleFiltersSchema,
  cadence: z.enum(["instant", "daily", "weekly"]).default("instant"),
  paused: z.boolean().optional(),
  webhookUrl: WebhookField,
});

/** Edits: every field optional and without defaults (a default would overwrite what the member did not touch). */
export const RulePatch = z
  .object({
    name: z.string().trim().min(1, "give the rule a name").max(80),
    filters: RuleFiltersSchema,
    cadence: z.enum(["instant", "daily", "weekly"]),
    paused: z.boolean(),
    webhookUrl: z.string().max(2_000).nullable(),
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

export type WebhookCheck =
  /** `change` null: the body did not mention the webhook. Otherwise the URL to store (null = remove it). */
  | { ok: true; change: { webhookUrl: string | null } | null }
  /** The plan has no webhooks: answered as a plan limit (402), like a rule past the rule limit. */
  | { ok: false; reason: "plan" }
  | { ok: false; reason: "invalid"; detail: string };

export function checkRuleWebhook(plan: PlanId, webhookUrl: string | null | undefined): WebhookCheck {
  if (webhookUrl === undefined) return { ok: true, change: null };
  if (webhookUrl === null || webhookUrl.trim() === "") return { ok: true, change: { webhookUrl: null } };
  if (!PLANS[plan].limits.webhooks) return { ok: false, reason: "plan" };
  const check = checkWebhookUrl(webhookUrl);
  if (!check.ok) return { ok: false, reason: "invalid", detail: check.detail };
  return { ok: true, change: { webhookUrl: check.url.href } };
}

/** alert_rules.channels with "webhook" present exactly when the rule has a webhook URL. */
export function channelsWith(channels: readonly string[], webhook: boolean): string[] {
  const rest = channels.filter((c) => c !== "webhook");
  return webhook ? [...rest, "webhook"] : rest;
}
