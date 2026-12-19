/**
 * Plan-change rules, shared by the API (lib/billing.ts) and the buttons that explain a change before it happens.
 * Pure and client-safe: imports only lib/plans and lib/env (for the contact address, a constant).
 *
 *  - Upgrade (higher plan, same interval): takes effect now; Stripe charges the prorated difference today.
 *  - Monthly → yearly (any plan): now. Stripe restarts the billing period and credits the unused part of the month.
 *  - Downgrade (lower plan, same interval): at the end of the paid period; nothing is refunded or credited.
 *  - Yearly → monthly: not done in place. Changing the interval moves Stripe's billing anchor and invoices at once,
 *    which would throw away the rest of a paid year; the person turns off renewal and picks monthly when it ends.
 *  - The plan already paid for while a downgrade waits: undoes the downgrade (nothing charged).
 */
import { PLANS, planRank, type Interval, type PaidPlanId } from "../plans";
import { env } from "../env";

export type ChangeTiming = "now" | "period_end" | "undo" | "same" | "unsupported";

export interface PlanPick {
  plan: PaidPlanId;
  interval: Interval;
}

export function changeTiming(from: PlanPick, to: PlanPick, nextPlan: PaidPlanId | null = null): ChangeTiming {
  if (from.plan === to.plan && from.interval === to.interval) return nextPlan && nextPlan !== to.plan ? "undo" : "same";
  if (from.interval === "year" && to.interval === "month") return "unsupported";
  if (from.interval === "month" && to.interval === "year") return "now";
  return planRank(to.plan) > planRank(from.plan) ? "now" : "period_end";
}

/** "$10", "$8.33". */
export function usd(n: number): string {
  return Number.isInteger(n) ? `$${n.toLocaleString("en-US")}` : `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** Price of a plan for an interval, in dollars. */
export function planPrice(plan: PaidPlanId | "free", interval: Interval): number {
  return interval === "year" ? PLANS[plan].yearly : PLANS[plan].monthly;
}

/** Whole months a yearly plan saves against twelve monthly payments (2 for every plan today). */
export function monthsFree(plan: PaidPlanId): number {
  const p = PLANS[plan];
  if (!p.monthly) return 0;
  return Math.round((p.monthly * 12 - p.yearly) / p.monthly);
}

/** The yearly price spread over twelve months, rounded down to the cent ("$8.33"). */
export function yearlyPerMonth(plan: PaidPlanId): number {
  return Math.floor((PLANS[plan].yearly / 12) * 100) / 100;
}

export function intervalWord(i: Interval): string {
  return i === "year" ? "yearly" : "monthly";
}

/** "Pro (yearly)". */
export function pickLabel(p: PlanPick): string {
  return `${PLANS[p.plan].name} (${intervalWord(p.interval)})`;
}

/** "Jan 19, 2027" in UTC (Stripe periods are instants; the day is the same everywhere that matters to a renewal). */
export function shortDate(d: Date | string | number | null | undefined): string | null {
  if (d == null) return null;
  const date = new Date(d);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

/** Why a change can't happen in place, in words (the API's `message`; the buttons explain it before asking). */
export const REFUSAL_COPY = {
  no_subscription: "You don't have a paid plan yet. Choose one on the pricing page.",
  same: "That's already your plan.",
  unsupported: "Yearly plans switch to monthly at renewal: turn off auto-renew under Manage billing, then choose a monthly plan when your year ends. To upgrade now, pick the yearly version of the plan.",
  unknown_price: `We couldn't read your current plan. Email ${env.contactEmail()} and we'll sort it out.`,
} as const;
