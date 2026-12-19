/**
 * Billing I/O: Stripe Checkout, the subscription mirror, plan changes, cancellation and the customer portal.
 * The rules themselves are pure and tested (lib/billing/core.ts, lib/billing/change.ts); this file talks to Stripe
 * and Postgres around them. Called only from signed-in routes, the success page and the Stripe webhook — never
 * from public traffic (CLAUDE.md: public pages never touch Neon).
 *
 * The Stripe account is shared with sibling products through an organisation key (lib/stripe.ts): everything we
 * create is tagged metadata.app = "patronwire", and that key may lack some read permissions, so every retrieve that
 * is only a bonus degrades instead of failing.
 */
import type Stripe from "stripe";
import { and, eq, inArray, isNull, ne } from "drizzle-orm";
import { db, schema } from "./db";
import { stripe } from "./stripe";
import { env } from "./env";
import { logOps } from "./ops";
import { recordError, errorMessage } from "./errors";
import { notifyOwner } from "./mail/send";
import { getEntitlements, LIVE_STATUSES } from "./entitlements";
import { isPaidPlan, type Interval, type PaidPlanId } from "./plans";
import {
  APP_TAG,
  customerIdOf,
  envPriceLookup,
  isInterval,
  isOurs,
  keepGoingParams,
  pickLiveSubscription,
  planFromPrice,
  planInForce,
  priceIdFor,
  subscriptionRow,
  type SubscriptionRow,
} from "./billing/core";
import { changeTiming, type PlanPick } from "./billing/change";
import { mergeStatus, mergeStatusSql, TERMINAL_STATUSES } from "./billing/status";
import { checkoutIdempotencyKey, checkoutSessionParams, triageSessions } from "./billing/checkout";
import { NO_RESTORE, missedRestore, restoreMemory, restoreUpdate, type MissedRestore } from "./billing/restore";
import type { BillingStatus, CheckoutResponse } from "./billing/types";

const isLiveStatus = (s: string | null | undefined): boolean => (LIVE_STATUSES as readonly string[]).includes(s ?? "");
const isTerminalStatus = (s: string | null | undefined): boolean => (TERMINAL_STATUSES as readonly string[]).includes(s ?? "");

/* ------------------------------------------------------------------ errors */

/** Stripe refused because the key lacks a permission (a restricted / organisation key), not because of the request. */
export function isPermissionError(e: unknown): boolean {
  const err = e as { type?: string; statusCode?: number; message?: string } | null;
  return err?.type === "StripePermissionError" || err?.statusCode === 403 || /permission/i.test(err?.message ?? "");
}

/** A Stripe object we referenced no longer exists (deleted customer, test-mode id in live mode…). */
export function isMissing(e: unknown, param?: string): boolean {
  const err = e as { code?: string; param?: string; statusCode?: number } | null;
  return err?.code === "resource_missing" && (!param || err?.param === param);
}

export class BillingPermissionError extends Error {
  constructor(public missing: string) {
    super(`Stripe key lacks ${missing}`);
    this.name = "BillingPermissionError";
  }
}

/** A change the rules do not allow (the route answers 400 with `reason`). */
export class ChangeRefused extends Error {
  constructor(public reason: "no_subscription" | "same" | "unsupported" | "unknown_price") {
    super(`plan change refused: ${reason}`);
    this.name = "ChangeRefused";
  }
}

/* ------------------------------------------------------------------ reads */

export type SubscriptionRecord = typeof schema.subscriptions.$inferSelect;

/**
 * The subscription that grants the plan (active, trialing, past_due), or null. Should two be live at once (two
 * checkouts both paid), the highest plan wins (pickLiveSubscription), never just the one updated last.
 */
export async function liveSubscription(userId: string): Promise<SubscriptionRecord | null> {
  const rows = await db()
    .select()
    .from(schema.subscriptions)
    .where(and(eq(schema.subscriptions.userId, userId), inArray(schema.subscriptions.status, [...LIVE_STATUSES])))
    .limit(10);
  return pickLiveSubscription(rows);
}

export async function billingCustomerId(userId: string): Promise<string | null> {
  const [row] = await db().select({ id: schema.users.stripeCustomerId }).from(schema.users).where(eq(schema.users.id, userId)).limit(1);
  return row?.id ?? null;
}

export type { BillingStatus };

/** What the pricing buttons and the plan panel need to know about the signed-in person. */
export async function billingStatus(userId: string): Promise<BillingStatus> {
  const [ent, sub, customerId] = await Promise.all([getEntitlements(userId), liveSubscription(userId), billingCustomerId(userId)]);
  const paid = sub && isPaidPlan(sub.plan) ? sub : null;
  return {
    signedIn: true,
    plan: ent.plan,
    trialEndsAt: ent.compUntil ? ent.compUntil.toISOString() : null,
    subscription: paid
      ? {
          plan: paid.plan as PaidPlanId,
          interval: isInterval(paid.interval) ? paid.interval : "month",
          status: paid.status,
          currentPeriodEnd: paid.currentPeriodEnd ? paid.currentPeriodEnd.toISOString() : null,
          cancelAtPeriodEnd: paid.cancelAtPeriodEnd,
          nextPlan: isPaidPlan(paid.nextPlan) ? paid.nextPlan : null,
        }
      : null,
    canManageBilling: Boolean(customerId),
  };
}

/* ------------------------------------------------------------------ subscription mirror */

export type SyncResult = { ok: true; row: SubscriptionRow } | { ok: false; reason: string };

/**
 * Upsert the `subscriptions` row from a Stripe subscription (idempotent) and remember the customer on the user.
 * Stripe may deliver events out of order: a status never moves out of a terminal state (canceled,
 * incomplete_expired) and never falls back to "incomplete" once the subscription went live (lib/billing/status.ts).
 * Postgres applies that rule against the row as it is at write time, so two handlers racing (a late "updated"
 * read before the deletion, and "deleted") can never write a canceled subscription back to active.
 */
export async function syncSubscription(sub: Stripe.Subscription): Promise<SyncResult> {
  const mapped = subscriptionRow(sub, envPriceLookup);
  if (!mapped.ok) {
    if (mapped.reason === "unknown_price") {
      await recordError("server", "stripe: PatronWire subscription with an unknown price", { subscriptionId: sub.id, priceId: sub.items?.data?.[0]?.price?.id ?? null }, { route: "billing" });
    }
    return { ok: false, reason: mapped.reason };
  }
  const row = mapped.row;
  const d = db();
  const col = schema.subscriptions.status;
  // Read only to notice a subscription going live (duplicate check below); the write does not depend on it.
  const [before] = await d.select({ status: col }).from(schema.subscriptions).where(eq(schema.subscriptions.id, row.id)).limit(1);
  const fields = {
    userId: row.userId,
    plan: row.plan,
    interval: row.interval,
    priceId: row.priceId,
    currentPeriodEnd: row.currentPeriodEnd,
    cancelAtPeriodEnd: row.cancelAtPeriodEnd,
    nextPlan: row.nextPlan,
    updatedAt: new Date(),
  };
  // Inside ON CONFLICT DO UPDATE, "subscriptions"."status" is the stored row: the merge happens as the write lands.
  const [written] = await d
    .insert(schema.subscriptions)
    .values({ id: row.id, ...fields, status: row.status })
    .onConflictDoUpdate({ target: schema.subscriptions.id, set: { ...fields, status: mergeStatusSql(col, row.status) } })
    .returning({ status: col });
  const status = written?.status ?? mergeStatus(before?.status ?? null, row.status);
  const customerId = customerIdOf(sub);
  if (customerId) await d.update(schema.users).set({ stripeCustomerId: customerId }).where(eq(schema.users.id, row.userId));
  if (isLiveStatus(status) && !isLiveStatus(before?.status)) await warnIfDuplicate(row.userId, row.id, row.plan);
  return { ok: true, row: { ...row, status } };
}

/**
 * A second live subscription for the same person (two checkouts both paid): logged and the owner told, once, when
 * the newer one goes live, to refund and cancel by hand. Entitlements follow the highest plan meanwhile. Never
 * throws: a failed notice must not make Stripe resend the event.
 */
async function warnIfDuplicate(userId: string, subscriptionId: string, plan: string): Promise<void> {
  try {
    const others = await db()
      .select({ id: schema.subscriptions.id, plan: schema.subscriptions.plan, status: schema.subscriptions.status })
      .from(schema.subscriptions)
      .where(and(eq(schema.subscriptions.userId, userId), inArray(schema.subscriptions.status, [...LIVE_STATUSES]), ne(schema.subscriptions.id, subscriptionId)))
      .limit(10);
    if (others.length === 0) return;
    const list = others.map((o) => `${o.id} (${o.plan}, ${o.status})`);
    await logOps("billing", "warn", "two live subscriptions for one user", { userId, subscriptionId, plan, others: list });
    await notifyOwner(
      "Two live subscriptions for one person",
      [
        `User ${userId} now has more than one live PatronWire subscription, so they are being charged twice.`,
        `Newest: ${subscriptionId} (${plan}). Already live: ${list.join(", ")}.`,
        "Their plan follows the highest of them. Cancel the duplicate in Stripe and refund what it charged.",
      ].join("\n"),
    );
  } catch (e) {
    console.warn(`[billing] duplicate-subscription check failed: ${errorMessage(e)}`);
  }
}

/**
 * The subscription as Stripe has it now, or null when the key may not read it (the event payload then carries
 * the data). Fresh reads protect against events delivered out of order.
 */
export async function retrieveSubscription(subId: string, where: string): Promise<Stripe.Subscription | null> {
  try {
    return await stripe().subscriptions.retrieve(subId);
  } catch (e) {
    if (isPermissionError(e)) {
      await logOps("billing", "info", `stripe ${where}: subscription retrieve not permitted, using the event payload`, { subId });
      return null;
    }
    throw e;
  }
}

/* ------------------------------------------------------------------ checkout */

/** The user's Stripe customer: the stored one, or a new one tagged with the app and user (idempotent per user). */
async function ensureCustomer(userId: string, email: string, forceNew = false): Promise<string> {
  if (!forceNew) {
    const stored = await billingCustomerId(userId);
    if (stored) return stored;
  }
  const customer = await stripe().customers.create(
    { email: email || undefined, metadata: { app: APP_TAG, userId } },
    // Two quick clicks create one customer, not two (Stripe keeps idempotency keys for 24 hours).
    forceNew ? undefined : { idempotencyKey: `patronwire-customer-${userId}` },
  );
  const d = db();
  if (forceNew) {
    await d.update(schema.users).set({ stripeCustomerId: customer.id }).where(eq(schema.users.id, userId));
    return customer.id;
  }
  await d.update(schema.users).set({ stripeCustomerId: customer.id }).where(and(eq(schema.users.id, userId), isNull(schema.users.stripeCustomerId)));
  return (await billingCustomerId(userId)) ?? customer.id;
}

const successPath = (sessionId: string) => `/checkout/success?session_id=${encodeURIComponent(sessionId)}`;

interface Settled {
  /** Paid already: where to show it instead of opening a second checkout. */
  redirect?: string;
  /** An open session for the same plan, sent again. */
  reuse?: string;
  /** Sessions expired just now (part of the idempotency key). */
  expired: string[];
}

/**
 * Before a new Checkout Session: the person's sessions from the last day (lib/billing/checkout.ts triageSessions).
 * A completed one whose subscription is live means they paid and our mirror has not caught up (late webhook,
 * success page closed): no second checkout. An open one for the same plan is reused; open ones for another plan
 * are expired, so two can never both be paid. The organisation key may not list sessions: then this is skipped.
 */
async function settleSessions(customerId: string, userId: string, pick: PlanPick): Promise<Settled> {
  const s = stripe();
  const nowSec = Math.floor(Date.now() / 1000);
  let listed: Stripe.Checkout.Session[];
  try {
    listed = (await s.checkout.sessions.list({ customer: customerId, created: { gte: nowSec - 86_400 }, limit: 20 })).data;
  } catch (e) {
    if (isMissing(e)) return { expired: [] }; // the stored customer is gone; createCheckout starts a fresh one
    if (!isPermissionError(e)) throw e;
    await logOps("billing", "info", "stripe checkout: session list not permitted, skipping the duplicate guard", { userId });
    return { expired: [] };
  }
  const t = triageSessions(listed, userId, pick, nowSec);
  for (const c of t.completed) {
    const sub = await retrieveSubscription(c.subscriptionId, "checkout guard");
    if (sub && isLiveStatus(sub.status)) {
      await syncSubscription(sub);
      return { redirect: successPath(c.id), expired: [] };
    }
  }
  const expired: string[] = [];
  for (const id of t.expire) {
    try {
      await s.checkout.sessions.expire(id);
      expired.push(id);
    } catch (e) {
      if (isPermissionError(e)) {
        await logOps("billing", "info", "stripe checkout: session expire not permitted", { userId, sessionId: id });
        break;
      }
      // It may have been paid a moment ago in another tab, or lapsed by itself.
      const again = await s.checkout.sessions.retrieve(id).catch(() => null);
      if (again?.status === "complete") return { redirect: successPath(id), expired };
      if (again?.status === "expired") continue;
      throw e;
    }
  }
  return t.reuse ? { reuse: t.reuse.url, expired } : { expired };
}

/**
 * A Stripe Checkout Session for a paid plan: its hosted URL, or where to go instead when the person turns out to
 * have paid already. One session per person and plan at a time (settleSessions, plus an idempotency key for two
 * requests at the same instant).
 */
export async function createCheckout(user: { id: string; email: string }, pick: PlanPick): Promise<CheckoutResponse> {
  const s = stripe();
  let customerId = await ensureCustomer(user.id, user.email);
  const settled = await settleSessions(customerId, user.id, pick);
  if (settled.redirect) {
    await logOps("billing", "info", "checkout skipped: already paid", { userId: user.id, plan: pick.plan, interval: pick.interval });
    return { url: null, redirect: settled.redirect };
  }
  if (settled.reuse) {
    await logOps("billing", "info", "checkout resumed", { userId: user.id, plan: pick.plan, interval: pick.interval });
    return { url: settled.reuse };
  }
  const create = (cid: string) =>
    s.checkout.sessions.create(checkoutSessionParams({ userId: user.id, customerId: cid, pick, site: env.siteUrl() }), {
      idempotencyKey: checkoutIdempotencyKey(user.id, cid, pick, settled.expired, Date.now()),
    });
  let session: Stripe.Checkout.Session;
  try {
    session = await create(customerId);
  } catch (e) {
    // The stored customer no longer exists on Stripe (deleted, or a test-mode id): start a fresh one.
    if (!isMissing(e, "customer")) throw e;
    customerId = await ensureCustomer(user.id, user.email, true);
    session = await create(customerId);
  }
  if (!session.url) throw new Error("Stripe did not return a checkout URL");
  await logOps("billing", "info", "checkout started", { userId: user.id, plan: pick.plan, interval: pick.interval });
  return { url: session.url };
}

export type CheckoutOutcome =
  | { state: "active"; plan: PaidPlanId; interval: Interval; status: string; currentPeriodEnd: Date | null; cancelAtPeriodEnd: boolean }
  | { state: "pending"; plan: PaidPlanId | null; interval: Interval | null }
  /** The session lapsed unpaid, or the subscription it started has ended since. */
  | { state: "ended"; reason: "expired" | "ended"; plan: PaidPlanId | null; interval: Interval | null }
  | { state: "invalid" };

/**
 * The success page verifies the session itself, so access unlocks even before the webhook lands: the session must
 * be ours (metadata.app) and this user's; its subscription is mirrored at once. Never trusts the query string for
 * the plan — only what Stripe says.
 */
export async function syncCheckoutSession(sessionId: string, userId: string): Promise<CheckoutOutcome> {
  if (!/^cs_[A-Za-z0-9_]{8,200}$/.test(sessionId)) return { state: "invalid" };
  const s = stripe();
  let session: Stripe.Checkout.Session;
  try {
    session = await s.checkout.sessions.retrieve(sessionId, { expand: ["subscription"] });
  } catch (e) {
    if (isMissing(e)) return { state: "invalid" };
    if (!isPermissionError(e)) throw e;
    // Expanding the subscription needs a permission the organisation key may lack: the session alone, then.
    session = await s.checkout.sessions.retrieve(sessionId);
  }
  const owner = session.metadata?.userId || session.client_reference_id;
  if (!isOurs(session) || owner !== userId) return { state: "invalid" };
  const plan = isPaidPlan(session.metadata?.plan) ? session.metadata.plan : null;
  const interval = isInterval(session.metadata?.interval) ? session.metadata.interval : null;
  const customerId = customerIdOf(session);
  if (customerId) await db().update(schema.users).set({ stripeCustomerId: customerId }).where(eq(schema.users.id, userId));
  // Stripe only sends people here once a session completes; an expired one is an old link, never paid.
  if (session.status === "expired") return { state: "ended", reason: "expired", plan, interval };
  if (session.status !== "complete" || !session.subscription) return { state: "pending", plan, interval };

  const subId = typeof session.subscription === "string" ? session.subscription : session.subscription.id;
  const sub = typeof session.subscription === "string" ? await retrieveSubscription(subId, "checkout success") : session.subscription;
  if (sub) {
    const r = await syncSubscription(sub);
    const status = r.ok ? r.row.status : sub.status;
    if (r.ok && isLiveStatus(status)) {
      return { state: "active", plan: r.row.plan, interval: r.row.interval, status, currentPeriodEnd: r.row.currentPeriodEnd, cancelAtPeriodEnd: r.row.cancelAtPeriodEnd };
    }
    if (isTerminalStatus(status)) return { state: "ended", reason: "ended", plan, interval };
  }
  // No read permission, or not live yet: the webhook may already have mirrored it.
  const [row] = await db().select().from(schema.subscriptions).where(and(eq(schema.subscriptions.id, subId), eq(schema.subscriptions.userId, userId))).limit(1);
  if (row && isPaidPlan(row.plan) && isLiveStatus(row.status)) {
    return { state: "active", plan: row.plan, interval: isInterval(row.interval) ? row.interval : "month", status: row.status, currentPeriodEnd: row.currentPeriodEnd, cancelAtPeriodEnd: row.cancelAtPeriodEnd };
  }
  if (row && isTerminalStatus(row.status)) return { state: "ended", reason: "ended", plan, interval };
  return { state: "pending", plan, interval };
}

/* ------------------------------------------------------------------ plan changes */

export interface ChangeResult {
  effective: "now" | "period_end";
  /** An upgrade whose payment needs the bank's confirmation: the old plan stays until it goes through. */
  pending?: boolean;
  /** For period_end: when the new plan starts (ISO). */
  startsAt?: string | null;
}

const iso = (sec: number | null | undefined) => (sec ? new Date(sec * 1000).toISOString() : null);

/**
 * Move the live subscription to another paid plan / interval (rules: lib/billing/change.ts).
 *  • Now (upgrade, or monthly → yearly): Stripe invoices the prorated difference at once; with
 *    pending_if_incomplete the new price only takes hold once that payment succeeds (3-D Secure, a decline or no
 *    card on file leaves the old plan in place → { pending: true }). See upgradeNow for what is undone first and
 *    put back if the payment never happens.
 *  • Period end (downgrade): nothing is charged, refunded or credited. The price moves to the lower plan without
 *    proration, so the next renewal bills it; the plan paid for stays in force until then (metadata paid_plan /
 *    paid_until, read by planInForce). Choosing the paid plan again undoes it.
 * A scheduled cancellation is taken back: changing plans means staying. It is taken back in the same request as the
 * change itself, so a change that fails never leaves renewal switched back on by itself.
 */
export async function changePlan(userId: string, to: PlanPick): Promise<ChangeResult> {
  const current = await liveSubscription(userId);
  if (!current || !isPaidPlan(current.plan)) throw new ChangeRefused("no_subscription");
  const s = stripe();
  try {
    const sub = await s.subscriptions.retrieve(current.id);
    const item = sub.items.data[0];
    if (!item) throw new Error("subscription has no item");
    const priced = planFromPrice(item.price, envPriceLookup, sub.metadata);
    if (!priced) throw new ChangeRefused("unknown_price");
    const { plan: paid, nextPlan: waiting } = planInForce(priced.plan, sub.metadata, item.current_period_end);
    const timing = changeTiming({ plan: paid, interval: priced.interval }, to, waiting);
    if (timing === "same" || timing === "unsupported") throw new ChangeRefused(timing);

    const keepGoing = keepGoingParams(sub) ?? {};

    if (timing === "undo") {
      const updated = await s.subscriptions.update(sub.id, {
        items: [{ id: item.id, price: priceIdFor(paid, priced.interval) }],
        proration_behavior: "none",
        metadata: { plan: paid, interval: priced.interval, paid_plan: "", paid_until: "", ...NO_RESTORE },
        ...keepGoing,
      });
      await syncSubscription(updated);
      return { effective: "now" };
    }

    if (timing === "period_end") {
      // Already waiting for exactly this plan: only a scheduled end to take back, if any.
      if (waiting && to.plan === priced.plan && to.interval === priced.interval) {
        if (keepGoingParams(sub)) await syncSubscription(await s.subscriptions.update(sub.id, keepGoing));
        return { effective: "period_end", startsAt: iso(item.current_period_end) };
      }
      const updated = await s.subscriptions.update(sub.id, {
        items: [{ id: item.id, price: priceIdFor(to.plan, to.interval) }],
        proration_behavior: "none",
        metadata: { plan: to.plan, interval: to.interval, paid_plan: paid, paid_until: String(item.current_period_end), ...NO_RESTORE },
        ...keepGoing,
      });
      await syncSubscription(updated);
      return { effective: "period_end", startsAt: iso(item.current_period_end) };
    }

    return await upgradeNow(sub, item, { paid, interval: priced.interval, waiting }, to);
  } catch (e) {
    if (e instanceof ChangeRefused) throw e;
    if (isPermissionError(e)) throw new BillingPermissionError("Subscriptions write");
    throw e;
  }
}

/**
 * An upgrade that starts now, as a pending update: the new price, its metadata and taking back a cancel at period
 * end all apply together, and only once the prorated invoice is paid.
 * Two things cannot wait for that and are done just before (lib/billing/restore.ts): a downgrade waiting for the
 * renewal goes back to the price paid for this period (so Stripe prorates from what was paid; nothing charged), and
 * a portal cancellation (cancel_at, which a pending update cannot carry) is taken back. What they were is kept in
 * metadata restore_*, which the upgrade itself clears. If the upgrade request fails they are put back at once; if
 * it waits for the bank and lapses, the webhook puts them back (customer.subscription.pending_update_expired).
 */
async function upgradeNow(
  sub: Stripe.Subscription,
  item: Stripe.SubscriptionItem,
  from: { paid: PaidPlanId; interval: Interval; waiting: PaidPlanId | null },
  to: PlanPick,
): Promise<ChangeResult> {
  const s = stripe();
  const portalCancel = sub.cancel_at != null && !sub.cancel_at_period_end;
  const prepared = Boolean(from.waiting) || portalCancel;
  if (prepared) {
    await s.subscriptions.update(sub.id, {
      ...(from.waiting ? { items: [{ id: item.id, price: priceIdFor(from.paid, from.interval) }], proration_behavior: "none" as const } : {}),
      ...(portalCancel ? { cancel_at: "" as const } : {}),
      metadata: {
        plan: from.paid,
        interval: from.interval,
        paid_plan: "",
        paid_until: "",
        ...restoreMemory({ waiting: from.waiting, periodEnd: item.current_period_end, cancelAt: portalCancel ? sub.cancel_at : null }),
      },
    });
  }
  let updated: Stripe.Subscription;
  try {
    updated = await s.subscriptions.update(sub.id, {
      items: [{ id: item.id, price: priceIdFor(to.plan, to.interval) }],
      proration_behavior: "always_invoice",
      payment_behavior: "pending_if_incomplete",
      metadata: { plan: to.plan, interval: to.interval, paid_plan: "", paid_until: "", ...NO_RESTORE },
      ...(sub.cancel_at_period_end ? { cancel_at_period_end: false } : {}),
    });
  } catch (e) {
    if (prepared) await putBackAfterFailedUpgrade(sub.id);
    throw e;
  }
  // Pending: the mirror shows what is in force meanwhile (the old plan, with anything prepared above).
  await syncSubscription(updated);
  return updated.pending_update ? { effective: "now", pending: true } : { effective: "now" };
}

/** The upgrade request failed after its preparation: put back what that undid, from the subscription as it is now. */
async function putBackAfterFailedUpgrade(subId: string): Promise<void> {
  try {
    await restoreLapsedUpgrade(await stripe().subscriptions.retrieve(subId), "plan change failed");
  } catch (e) {
    await recordError("server", `plan change: could not put back the waiting downgrade / cancellation: ${errorMessage(e)}`, { subscriptionId: subId }, { route: "billing" });
  }
}

/**
 * Put back what an unpaid upgrade undid (lib/billing/restore.ts restoreUpdate), then mirror the subscription.
 * Called when the upgrade request failed, and by the webhook when Stripe drops a pending update.
 */
export async function restoreLapsedUpgrade(sub: Stripe.Subscription, where: string): Promise<void> {
  const nowSec = Math.floor(Date.now() / 1000);
  const params = restoreUpdate(sub, nowSec);
  if (!params) {
    await syncSubscription(sub);
    return;
  }
  // Read before the update clears the memory it is computed from.
  const missed = missedRestore(sub, nowSec);
  const updated = await stripe().subscriptions.update(sub.id, params);
  await logOps("billing", "info", `${where}: put back what an unpaid upgrade undid`, {
    subscriptionId: sub.id,
    downgrade: params.items ? (params.metadata.plan ?? null) : null,
    cancelAt: params.cancel_at ?? null,
  });
  await syncSubscription(updated);
  if (missed) await warnMissedRestore(sub, missed);
}

/**
 * The upgrade lapsed at the period end, after the subscription had renewed on what its preparation left in place
 * (lib/billing/restore.ts missedRestore): the person was charged for a plan or a renewal they had called off. Too
 * late to put back automatically; logged and the owner told, to refund or adjust by hand. Never throws.
 */
async function warnMissedRestore(sub: Stripe.Subscription, missed: MissedRestore): Promise<void> {
  const userId = sub.metadata?.userId ?? "unknown";
  const what = [
    missed.downgrade ? `a switch down to ${missed.downgrade} at renewal` : null,
    missed.cancelAt != null ? `a cancellation due ${new Date(missed.cancelAt * 1000).toISOString()}` : null,
  ]
    .filter(Boolean)
    .join(" and ");
  await logOps("billing", "warn", "unpaid upgrade lapsed after the renewal: scheduled change missed", {
    subscriptionId: sub.id,
    userId,
    downgrade: missed.downgrade,
    cancelAt: missed.cancelAt,
  });
  await notifyOwner(
    "Renewal charged for a change the person had scheduled",
    [
      `Subscription ${sub.id} (user ${userId}) had ${what}.`,
      "An upgrade attempted in the last day of the period set that aside, was never paid, and lapsed at the period end, after the subscription had already renewed without it.",
      "Check the renewal invoice in Stripe: refund the difference or the renewal, and set the switch or the cancellation again if the person still wants it.",
    ].join("\n"),
  );
}

/**
 * Cancel at the end of the paid period — the plan keeps working until then and nothing more is charged — or take
 * that back before the period ends (however it was set: our button or the portal's cancel_at).
 */
export async function setCancelAtPeriodEnd(subscriptionId: string, cancel: boolean): Promise<{ endsAt: string | null; cancelAtPeriodEnd: boolean }> {
  try {
    const s = stripe();
    const params = cancel ? { cancel_at_period_end: true } : keepGoingParams(await s.subscriptions.retrieve(subscriptionId));
    // The person's own choice now: an unpaid upgrade lapsing later must not bring an older cancellation back.
    const updated = params
      ? await s.subscriptions.update(subscriptionId, { ...params, metadata: { restore_cancel_at: "" } })
      : await s.subscriptions.retrieve(subscriptionId);
    const r = await syncSubscription(updated);
    return { endsAt: iso(updated.items.data[0]?.current_period_end), cancelAtPeriodEnd: r.ok ? r.row.cancelAtPeriodEnd : cancel };
  } catch (e) {
    if (isPermissionError(e)) throw new BillingPermissionError("Subscriptions write");
    throw e;
  }
}

/* ------------------------------------------------------------------ customer portal */

const PORTAL_STATE_KEY = "stripe_portal_config";
let portalConfigCache: string | null = null;

/**
 * PatronWire's own customer-portal configuration: STRIPE_PORTAL_CONFIG, else the id cached in app_state, else an
 * active configuration tagged app=patronwire, else a new one (invoices, card update, cancel at period end; plan
 * switching stays in our own UI). Other apps' configurations on the shared account are never used.
 */
async function portalConfiguration(): Promise<string> {
  if (portalConfigCache) return portalConfigCache;
  if (env.stripePortalConfig()) return (portalConfigCache = env.stripePortalConfig());
  const d = db();
  const [cached] = await d.select({ value: schema.appState.value }).from(schema.appState).where(eq(schema.appState.key, PORTAL_STATE_KEY)).limit(1);
  const cachedId = (cached?.value as { id?: string } | undefined)?.id;
  if (cachedId) return (portalConfigCache = cachedId);
  const s = stripe();
  let id: string | null = null;
  for await (const c of s.billingPortal.configurations.list({ active: true, limit: 100 })) {
    if (c.metadata?.app === APP_TAG) { id = c.id; break; }
  }
  if (!id) {
    const site = env.siteUrl();
    const created = await s.billingPortal.configurations.create({
      metadata: { app: APP_TAG },
      business_profile: { headline: "PatronWire — sponsorship alerts for creators", privacy_policy_url: `${site}/privacy`, terms_of_service_url: `${site}/terms` },
      default_return_url: `${site}/dashboard?tab=plan`,
      features: {
        invoice_history: { enabled: true },
        payment_method_update: { enabled: true },
        subscription_cancel: {
          enabled: true,
          mode: "at_period_end",
          cancellation_reason: { enabled: true, options: ["too_expensive", "missing_features", "switched_service", "unused", "other"] },
        },
        // Plan switching happens in place through our API (upgrade now, downgrade at renewal).
        subscription_update: { enabled: false },
      },
    });
    id = created.id;
    await logOps("billing", "info", "stripe: created the PatronWire customer-portal configuration", { configuration: id });
  }
  await d
    .insert(schema.appState)
    .values({ key: PORTAL_STATE_KEY, value: { id } })
    .onConflictDoUpdate({ target: schema.appState.key, set: { value: { id }, updatedAt: new Date() } });
  return (portalConfigCache = id);
}

/** A Stripe customer-portal session (card, invoices, cancel). */
export async function portalUrl(customerId: string, returnPath = "/dashboard?tab=plan"): Promise<string> {
  const site = env.siteUrl();
  let configuration = await portalConfiguration();
  const create = (configuration: string) =>
    stripe().billingPortal.sessions.create({ customer: customerId, configuration, return_url: `${site}${returnPath}` });
  try {
    return (await create(configuration)).url;
  } catch (e) {
    // The cached configuration was deleted or deactivated on Stripe: forget it and find / make one again.
    if (!isMissing(e, "configuration") || env.stripePortalConfig()) throw e;
    portalConfigCache = null;
    await db().delete(schema.appState).where(eq(schema.appState.key, PORTAL_STATE_KEY));
    configuration = await portalConfiguration();
    return (await create(configuration)).url;
  }
}
