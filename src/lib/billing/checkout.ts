/**
 * Pure Checkout rules (no network): the session we ask Stripe for, and what to do with the sessions a person already
 * has, so that two checkouts can never both be paid (two tabs, or buying again while the webhook is late).
 * lib/billing.ts createCheckout does the I/O around these; tests/billing/checkout.test.ts covers them.
 */
import type Stripe from "stripe";
import { APP_TAG, checkoutMetadata, payeeDisplayName, priceIdFor, type PlanInterval, type PriceLookup, envPriceLookup } from "./core";

/** The Checkout Session for a paid plan. */
export function checkoutSessionParams(opts: {
  userId: string;
  customerId: string;
  pick: PlanInterval;
  site: string;
  lookup?: PriceLookup;
}): Stripe.Checkout.SessionCreateParams {
  const { userId, customerId, pick, site } = opts;
  const meta = checkoutMetadata(userId, pick.plan, pick.interval);
  return {
    mode: "subscription",
    line_items: [{ price: priceIdFor(pick.plan, pick.interval, opts.lookup ?? envPriceLookup), quantity: 1 }],
    customer: customerId,
    client_reference_id: userId,
    allow_promotion_codes: true,
    // A 100%-off promotion code makes the first invoice $0: no card is asked for then. Every paid checkout still
    // collects one (the amount due is above zero). A subscription started without a card bills nothing while the
    // code lasts; once a time-limited code runs out, renewal fails and Stripe's dunning takes over (past_due),
    // so codes for testing are best "forever" ones or cancelled after the test.
    payment_method_collection: "if_required",
    billing_address_collection: "auto",
    success_url: `${site}/checkout/success?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${site}/pricing?canceled=1`,
    metadata: meta,
    subscription_data: { metadata: meta },
    custom_text: { submit: { message: "Cancel anytime from your dashboard: your plan keeps working until the end of the period you paid for." } },
    // The account is shared with sibling products, so the payee name and colours are set per session.
    branding_settings: { display_name: payeeDisplayName(APP_TAG), background_color: "#f5f3ee", button_color: "#f2542d", border_style: "rounded" },
  };
}

/** The fields of a Checkout Session the triage reads. */
export interface SessionLike {
  id: string;
  status: string | null;
  url?: string | null;
  expires_at?: number | null;
  metadata?: Record<string, string> | null;
  subscription?: string | { id: string } | null;
}

export interface SessionTriage {
  /** An open session for exactly this plan and interval, with time left: sent again instead of a new one. */
  reuse: { id: string; url: string } | null;
  /** Open sessions for another plan (or about to lapse): expired before a new one opens. */
  expire: string[];
  /** Completed sessions with a subscription: maybe paid already, while the webhook is still on its way. */
  completed: { id: string; subscriptionId: string }[];
}

/** A reused session must have at least this long left, so it does not lapse while the person fills it in. */
export const REUSE_MIN_LEFT_SEC = 15 * 60;

/**
 * Sort the person's recent Checkout Sessions (Stripe's list for their customer). Only PatronWire sessions of this
 * user are touched: the account is shared with sibling products.
 */
export function triageSessions(sessions: SessionLike[], userId: string, pick: PlanInterval, nowSec: number): SessionTriage {
  const out: SessionTriage = { reuse: null, expire: [], completed: [] };
  for (const s of sessions) {
    const meta = s.metadata ?? {};
    if (meta.app !== APP_TAG || meta.userId !== userId) continue;
    if (s.status === "complete") {
      const subscriptionId = typeof s.subscription === "string" ? s.subscription : (s.subscription?.id ?? null);
      if (subscriptionId) out.completed.push({ id: s.id, subscriptionId });
      continue;
    }
    if (s.status !== "open") continue;
    const same = meta.plan === pick.plan && meta.interval === pick.interval;
    const timeLeft = (s.expires_at ?? 0) - nowSec;
    if (same && !out.reuse && s.url && timeLeft >= REUSE_MIN_LEFT_SEC) out.reuse = { id: s.id, url: s.url };
    else out.expire.push(s.id);
  }
  return out;
}

/** FNV-1a, 32 bits, as hex: a short stable digest for idempotency keys (not security). */
function fnv1a(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

export const CHECKOUT_KEY_WINDOW_MS = 10 * 60_000;

/**
 * Idempotency key for creating a Checkout Session: two requests for the same plan at the same moment (two tabs,
 * a double submit that got past the button) get one session back, not two. It changes with the customer, the
 * ten-minute window and the sessions just expired, so a plan picked again after another plan's session replaced it
 * gets a fresh session instead of Stripe replaying the one that was expired. Stripe keeps keys for 24 hours.
 */
export function checkoutIdempotencyKey(userId: string, customerId: string, pick: PlanInterval, expired: string[], nowMs: number): string {
  const bucket = Math.floor(nowMs / CHECKOUT_KEY_WINDOW_MS);
  const digest = fnv1a(`${customerId}|${[...expired].sort().join(",")}`);
  return `patronwire-checkout-${userId}-${pick.plan}-${pick.interval}-${bucket}-${digest}`;
}
