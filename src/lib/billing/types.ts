/** Billing shapes shared by the API and client components (type-only, client-safe). */
import type { Interval, PaidPlanId, PlanId } from "../plans";

/** GET /api/billing/status for a signed-in person. */
export interface BillingStatus {
  signedIn: true;
  /** The plan in force (a paid subscription, or Pro during the reverse trial / a comp). */
  plan: PlanId;
  /** Pro without a subscription until this instant (reverse trial or comp), ISO. */
  trialEndsAt: string | null;
  subscription: null | {
    plan: PaidPlanId;
    interval: Interval;
    status: string;
    currentPeriodEnd: string | null;
    cancelAtPeriodEnd: boolean;
    /** A downgrade waiting for the renewal. */
    nextPlan: PaidPlanId | null;
  };
  /** A Stripe customer exists, so the billing portal can open. */
  canManageBilling: boolean;
}

export type BillingStatusResponse = BillingStatus | { signedIn: false };

/**
 * POST /api/billing/checkout. `url: null` + `redirect` when a live paid plan exists (use change instead), or to the
 * success page when the person paid a moment ago and our records have not caught up yet.
 */
export type CheckoutResponse = { url: string } | { url: null; redirect: string };

/** POST /api/billing/change. */
export interface ChangeResponse {
  ok: true;
  effective: "now" | "period_end";
  startsAt?: string | null;
}

/** Error bodies the billing routes return (plus the contract's 401 / 400 shapes). */
export interface BillingErrorBody {
  error: string;
  detail?: string;
  /** Human sentence to show as-is. */
  message?: string;
  /** Where to send the person instead (portal URL, dashboard). */
  url?: string | null;
}
