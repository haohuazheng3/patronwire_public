/**
 * Pure billing rules (no database, no network): which Stripe objects are ours, Stripe price ↔ plan + interval,
 * and the subscription row we mirror. lib/billing.ts does the I/O around these; tests/billing covers them.
 */
import { env } from "../env";
import { PAID_PLANS, PLANS, isPaidPlan, planRank, type Interval, type PaidPlanId } from "../plans";

/** Every Stripe object PatronWire creates carries metadata.app = APP_TAG; the shared account holds other apps too. */
export const APP_TAG = "patronwire";

/**
 * The payee name Stripe Checkout shows, by app tag. A backend whitelist: never taken from a request, never a
 * separate Stripe account — the shared account is branded per session (branding_settings.display_name).
 */
export const PAYEE_DISPLAY_NAME: Readonly<Record<string, string>> = Object.freeze({ patronwire: "PatronWire" });

export function payeeDisplayName(app: string = APP_TAG): string {
  const name = Object.hasOwn(PAYEE_DISPLAY_NAME, app) ? PAYEE_DISPLAY_NAME[app] : undefined;
  if (!name) throw new Error(`no payee display name for app "${app}"`);
  return name;
}

export const INTERVALS: readonly Interval[] = ["month", "year"];

export function isInterval(v: unknown): v is Interval {
  return v === "month" || v === "year";
}

export interface PlanInterval {
  plan: PaidPlanId;
  interval: Interval;
}

/** Price id per plan × interval (STRIPE_PRICE_{PLAN}_{INTERVAL}); injectable for tests. */
export type PriceLookup = (plan: PaidPlanId, interval: Interval) => string;
export const envPriceLookup: PriceLookup = (plan, interval) => env.stripePrice(plan, interval);

/** The configured Stripe price for a plan; throws when it is not set (checkout must not open on a wrong price). */
export function priceIdFor(plan: PaidPlanId, interval: Interval, lookup: PriceLookup = envPriceLookup): string {
  const id = lookup(plan, interval);
  if (!id) throw new Error(`STRIPE_PRICE_${plan.toUpperCase()}_${interval.toUpperCase()} is not set`);
  return id;
}

export interface PriceLike {
  id?: string | null;
  metadata?: Record<string, string> | null;
  unit_amount?: number | null;
  recurring?: { interval?: string | null } | null;
}

/**
 * Stripe price → plan + interval. In order: the price's own metadata (plan, interval), the configured price ids,
 * the amount on a monthly/yearly price (PLANS), and last the subscription's metadata (`hint`, written at checkout
 * and on every plan change). null = not a PatronWire price.
 */
export function planFromPrice(
  price: PriceLike | null | undefined,
  lookup: PriceLookup = envPriceLookup,
  hint?: Record<string, string> | null,
): PlanInterval | null {
  if (!price) return null;
  const recurring: Interval | null = isInterval(price.recurring?.interval) ? (price.recurring!.interval as Interval) : null;
  const meta = price.metadata ?? {};
  if (isPaidPlan(meta.plan)) return { plan: meta.plan, interval: isInterval(meta.interval) ? meta.interval : (recurring ?? "month") };
  if (price.id) {
    for (const plan of PAID_PLANS) {
      for (const interval of INTERVALS) {
        const id = lookup(plan, interval);
        if (id && id === price.id) return { plan, interval };
      }
    }
  }
  const cents = price.unit_amount;
  if (recurring && typeof cents === "number" && cents > 0) {
    const byAmount = PAID_PLANS.find((p) => (recurring === "month" ? PLANS[p].monthly : PLANS[p].yearly) * 100 === cents);
    if (byAmount) return { plan: byAmount, interval: recurring };
  }
  if (hint && isPaidPlan(hint.plan)) return { plan: hint.plan, interval: recurring ?? (isInterval(hint.interval) ? hint.interval : "month") };
  return null;
}

/**
 * A subscription's plan for this period and the one it renews on. A downgrade moves the Stripe price to the lower
 * plan without proration (nothing refunded or credited) and records on the subscription the plan already paid for
 * (metadata paid_plan) and the end of that period (paid_until, unix seconds): until then the paid plan stays in
 * force. Once the period rolls over, paid_until no longer matches and the price's plan is the plan.
 */
export function planInForce(
  pricePlan: PaidPlanId,
  meta: Record<string, string> | null | undefined,
  periodEnd: number | null | undefined,
): { plan: PaidPlanId; nextPlan: PaidPlanId | null } {
  const paid = meta?.paid_plan;
  if (isPaidPlan(paid) && periodEnd && Number(meta?.paid_until) === periodEnd && planRank(paid) > planRank(pricePlan)) {
    return { plan: paid, nextPlan: pricePlan };
  }
  return { plan: pricePlan, nextPlan: null };
}

interface EndFields {
  cancel_at_period_end?: boolean | null;
  cancel_at?: number | null;
}

/**
 * The subscription is set to end (and will not renew). Stripe records that two ways: `cancel_at_period_end` (our
 * cancel button) and `cancel_at`, a time — what the customer portal sets, with cancel_at_period_end left false.
 * PickupChecker, 2026-11-15: reading only cancel_at_period_end kept a portal cancellation as "renewing".
 */
export function endsScheduled(sub: EndFields): boolean {
  return Boolean(sub.cancel_at_period_end) || sub.cancel_at != null;
}

/**
 * The update that takes a scheduled end back, whichever way it was set (null when nothing is scheduled).
 * A portal cancellation has only cancel_at, which takes "" to unset.
 */
export function keepGoingParams(sub: EndFields): { cancel_at_period_end: false } | { cancel_at: "" } | null {
  if (sub.cancel_at_period_end) return { cancel_at_period_end: false };
  if (sub.cancel_at != null) return { cancel_at: "" };
  return null;
}

/** The app tag of a webhook object: its own metadata, else (invoices) the subscription's metadata snapshot. */
export function appTagOf(obj: unknown): string | null {
  if (!obj || typeof obj !== "object") return null;
  const o = obj as {
    metadata?: Record<string, string> | null;
    parent?: { subscription_details?: { metadata?: Record<string, string> | null } | null } | null;
    subscription_details?: { metadata?: Record<string, string> | null } | null;
  };
  return o.metadata?.app || o.parent?.subscription_details?.metadata?.app || o.subscription_details?.metadata?.app || null;
}

export function isOurs(obj: unknown): boolean {
  return appTagOf(obj) === APP_TAG;
}

export interface SubscriptionLike extends EndFields {
  id: string;
  status: string;
  metadata?: Record<string, string> | null;
  customer?: string | { id: string } | null;
  items?: { data?: Array<{ current_period_end?: number | null; price?: PriceLike | null }> } | null;
}

/** The row mirrored into `subscriptions` (lib/db/schema.ts). */
export interface SubscriptionRow {
  id: string;
  userId: string;
  plan: PaidPlanId;
  interval: Interval;
  status: string;
  priceId: string | null;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  nextPlan: PaidPlanId | null;
}

export type RowResult = { ok: true; row: SubscriptionRow } | { ok: false; reason: "other_app" | "no_user" | "unknown_price" };

/** Stripe subscription → the row we keep. Only PatronWire subscriptions with a userId and a known price map. */
export function subscriptionRow(sub: SubscriptionLike, lookup: PriceLookup = envPriceLookup): RowResult {
  if (sub.metadata?.app !== APP_TAG) return { ok: false, reason: "other_app" };
  const userId = sub.metadata?.userId;
  if (!userId) return { ok: false, reason: "no_user" };
  const item = sub.items?.data?.[0];
  const pi = planFromPrice(item?.price, lookup, sub.metadata);
  if (!pi) return { ok: false, reason: "unknown_price" };
  const periodEnd = item?.current_period_end ?? null;
  const { plan, nextPlan } = planInForce(pi.plan, sub.metadata, periodEnd);
  return {
    ok: true,
    row: {
      id: sub.id,
      userId,
      plan,
      interval: pi.interval,
      status: sub.status,
      priceId: item?.price?.id ?? null,
      currentPeriodEnd: periodEnd ? new Date(periodEnd * 1000) : null,
      cancelAtPeriodEnd: endsScheduled(sub),
      nextPlan,
    },
  };
}

export function customerIdOf(obj: { customer?: string | { id: string } | null } | null | undefined): string | null {
  const c = obj?.customer;
  if (!c) return null;
  return typeof c === "string" ? c : c.id ?? null;
}

/**
 * The subscription that decides the plan when a person has more than one live one (two checkouts both paid): the
 * highest plan, the most recently updated breaking a tie. Never "whichever renewed last", which would drop a
 * Studio subscriber to Scout limits when the Scout one renews.
 */
export function pickLiveSubscription<T extends { plan: string; updatedAt: Date | null }>(rows: readonly T[]): T | null {
  let best: T | null = null;
  for (const r of rows) {
    if (!best) {
      best = r;
      continue;
    }
    const rank = isPaidPlan(r.plan) ? planRank(r.plan) : 0;
    const bestRank = isPaidPlan(best.plan) ? planRank(best.plan) : 0;
    if (rank > bestRank || (rank === bestRank && (r.updatedAt?.getTime() ?? 0) > (best.updatedAt?.getTime() ?? 0))) best = r;
  }
  return best;
}

/** Metadata on every Checkout Session and its subscription. */
export function checkoutMetadata(userId: string, plan: PaidPlanId, interval: Interval): Record<string, string> {
  return { app: APP_TAG, userId, plan, interval };
}
