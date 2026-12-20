/**
 * Pure Checkout rules (no network): the session we ask Stripe for, and what to do with the sessions a person already
 * has, so that two checkouts can never both be paid (two tabs, or buying again while the webhook is late).
 * lib/billing.ts createCheckout does the I/O around these; tests/billing/checkout.test.ts covers them.
 */
import type Stripe from "stripe";
import { APP_TAG, checkoutMetadata, isInterval, isOurs, payeeDisplayName, priceIdFor, type PlanInterval, type PriceLookup, envPriceLookup } from "./core";
import { isPaidPlan } from "../plans";

/** A promotion code this site accepts, with the id Stripe knows it by. */
export interface AppliedPromo {
  code: string;
  id: string;
}

/**
 * The promotion code a checkout request may use: the one it names, if the site's own list has it (lib/env.ts
 * stripePromoCodes), in the list's spelling; null otherwise. Stripe matches codes without regard to case, so this
 * does too. The Stripe account is shared with sibling products and promotion codes are account-wide: without this
 * list, any code created for another product (including a 100%-off one made for testing) would work here.
 */
export function allowedPromo(requested: unknown, allowed: readonly string[]): string | null {
  if (typeof requested !== "string") return null;
  const want = requested.trim().toLowerCase();
  if (!want || want.length > 64) return null;
  return allowed.find((c) => c.toLowerCase() === want) ?? null;
}

/** The Checkout Session for a paid plan. */
export function checkoutSessionParams(opts: {
  userId: string;
  customerId: string;
  pick: PlanInterval;
  site: string;
  lookup?: PriceLookup;
  /** An allowed promotion code, already looked up on Stripe. */
  promo?: AppliedPromo | null;
}): Stripe.Checkout.SessionCreateParams {
  const { userId, customerId, pick, site } = opts;
  const meta = checkoutMetadata(userId, pick.plan, pick.interval);
  const promo = opts.promo ?? null;
  return {
    mode: "subscription",
    line_items: [{ price: priceIdFor(pick.plan, pick.interval, opts.lookup ?? envPriceLookup), quantity: 1 }],
    customer: customerId,
    client_reference_id: userId,
    // Never allow_promotion_codes: Checkout's own code box takes every promotion code of the shared account. A code
    // from this site's list is attached here instead (Stripe refuses a session that sets both fields).
    ...(promo ? { discounts: [{ promotion_code: promo.id }] } : {}),
    // A 100%-off promotion code makes the first invoice $0: no card is asked for then. Every paid checkout still
    // collects one (the amount due is above zero). A subscription started without a card bills nothing while the
    // code lasts; once a time-limited code runs out, renewal fails and Stripe's dunning takes over (past_due),
    // so codes for testing are best "forever" ones or cancelled after the test.
    payment_method_collection: "if_required",
    billing_address_collection: "auto",
    success_url: `${site}/checkout/success?session_id={CHECKOUT_SESSION_ID}`,
    // Backing out of Checkout returns to the pricing page with the code still in the address, ready to try again.
    cancel_url: `${site}/pricing?canceled=1${promo ? `&promo=${encodeURIComponent(promo.code)}` : ""}`,
    // The session remembers its code, so an open session is only handed out again for the same code (triageSessions).
    metadata: promo ? { ...meta, promo: promo.code } : meta,
    subscription_data: { metadata: meta },
    custom_text: { submit: { message: "Cancel anytime from your dashboard: your plan keeps working until the end of the period you paid for." } },
    // The account is shared with sibling products, so the payee name and colours are set per session.
    branding_settings: { display_name: payeeDisplayName(APP_TAG), background_color: "#f5f3ee", button_color: "#f2542d", border_style: "rounded" },
  };
}

/** What a Checkout Session says about itself, as far as the success page is concerned. */
export type SessionVerdict =
  /** Another app's, or another person's. */
  | "invalid"
  /** Lapsed without being paid. */
  | "expired"
  /** Still open: the person has not finished it. */
  | "open"
  /** Finished, but Stripe has not confirmed a payment (a delayed method still clearing, or one that failed). */
  | "unpaid"
  /** Finished and paid, or nothing was due (a 100%-off code). */
  | "paid";

export interface SessionFacts {
  status: string | null;
  payment_status?: string | null;
  metadata?: Record<string, string> | null;
  client_reference_id?: string | null;
}

/**
 * Whether a Checkout Session unlocks anything for this person. Only a completed session whose payment Stripe
 * confirms counts: reaching the success URL proves nothing by itself (the link can be opened by hand with any
 * session id), and a completed session can still be unpaid.
 */
export function sessionVerdict(session: SessionFacts, userId: string): SessionVerdict {
  const owner = session.metadata?.userId || session.client_reference_id;
  if (!isOurs(session) || !owner || owner !== userId) return "invalid";
  if (session.status === "expired") return "expired";
  if (session.status !== "complete") return "open";
  return session.payment_status === "paid" || session.payment_status === "no_payment_required" ? "paid" : "unpaid";
}

/** What was bought in a Checkout Session, for the analytics purchase event. */
export interface PurchaseFacts {
  /** Charged in this session, in the currency's smallest unit (integer cents; 0 under a 100%-off code). */
  amount: number;
  /** Lower case, as Stripe writes it ("usd"). */
  currency: string;
  /** "pro_month". */
  item: string;
}

/**
 * The amount Stripe says the session charged and what it was for; null when Stripe gives no usable amount or
 * currency (nothing is reported then, rather than a made-up figure). The plan is the one the session was opened
 * for, falling back to the subscription's when the session carries none.
 */
export function purchaseFacts(
  session: { amount_total?: number | null; currency?: string | null; metadata?: Record<string, string> | null },
  fallback: PlanInterval,
): PurchaseFacts | null {
  const amount = session.amount_total;
  if (typeof amount !== "number" || !Number.isInteger(amount) || amount < 0) return null;
  const currency = typeof session.currency === "string" ? session.currency.trim().toLowerCase() : "";
  if (!/^[a-z]{3}$/.test(currency)) return null;
  const plan = isPaidPlan(session.metadata?.plan) ? session.metadata.plan : fallback.plan;
  const interval = isInterval(session.metadata?.interval) ? session.metadata.interval : fallback.interval;
  return { amount, currency, item: `${plan}_${interval}` };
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
 * user are touched: the account is shared with sibling products. `promo` is the promotion code this checkout
 * carries (null = none): an open session made with another code, or without one, would charge a different price,
 * so it is replaced instead of reused.
 */
export function triageSessions(sessions: SessionLike[], userId: string, pick: PlanInterval, nowSec: number, promo: string | null = null): SessionTriage {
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
    const same = meta.plan === pick.plan && meta.interval === pick.interval && (meta.promo ?? "") === (promo ?? "");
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
 * gets a fresh session instead of Stripe replaying the one that was expired. It also changes with the promotion
 * code: Stripe refuses a key sent again with different parameters. Stripe keeps keys for 24 hours.
 */
export function checkoutIdempotencyKey(userId: string, customerId: string, pick: PlanInterval, expired: string[], nowMs: number, promo: string | null = null): string {
  const bucket = Math.floor(nowMs / CHECKOUT_KEY_WINDOW_MS);
  const digest = fnv1a(`${customerId}|${[...expired].sort().join(",")}${promo ? `|promo:${promo}` : ""}`);
  return `patronwire-checkout-${userId}-${pick.plan}-${pick.interval}-${bucket}-${digest}`;
}
