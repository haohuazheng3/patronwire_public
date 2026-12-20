import type Stripe from "stripe";
import { and, eq, inArray, notInArray } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { stripe, stripeConfigured } from "@/lib/stripe";
import { env } from "@/lib/env";
import { chargeReversed, disputeOpened, restoreLapsedUpgrade, retrieveSubscription, syncSubscription } from "@/lib/billing";
import { customerIdOf, isOurs } from "@/lib/billing/core";
import { TERMINAL_STATUSES } from "@/lib/billing/status";
import { alertWebhookFailure, processStripeEvent, type Handled } from "@/lib/billing/webhook";
import { notifyOwner } from "@/lib/mail/send";
import { recordError, errorMessage } from "@/lib/errors";
import { logOps } from "@/lib/ops";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const HANDLED = new Set<string>([
  "checkout.session.completed",
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "customer.subscription.pending_update_applied",
  "customer.subscription.pending_update_expired",
  "invoice.paid",
  "invoice.payment_failed",
  "charge.refunded",
  "charge.dispute.created",
]);

/**
 * Events whose object carries no metadata.app (charges, disputes): whether they are ours is decided by their Stripe
 * customer, inside the handler, which answers "ignored" for another app's.
 */
const BY_CUSTOMER = new Set<string>(["charge.refunded", "charge.dispute.created"]);

const ROUTE = "/api/stripe/webhook";

const reply = (data: unknown, status = 200) => Response.json(data, { status, headers: { "cache-control": "no-store" } });

/**
 * Stripe → us. Raw-body signature check (STRIPE_WEBHOOK_SECRET), then only objects tagged metadata.app = "patronwire"
 * (invoices carry the tag on their subscription snapshot; charges and disputes are matched by customer): the Stripe
 * account is shared with sibling products.
 *
 * Idempotent by event id, recorded only once the work is done (lib/billing/webhook.ts processStripeEvent): an id
 * already in stripe_events is answered 200; otherwise the handler runs and the id is written after it succeeds. A
 * handler that fails leaves no trace, is logged, the owner is emailed (once an hour per event type at most), and
 * Stripe is answered 500 so it sends the event again. Every branch is idempotent, so the one repeat this order
 * allows (two deliveries racing) does no harm. Nothing here throws unhandled.
 */
export async function POST(req: Request) {
  const secret = env.stripeWebhookSecret();
  if (!secret || !stripeConfigured()) return reply({ error: "not configured" }, 503);
  const sig = req.headers.get("stripe-signature");
  if (!sig) return reply({ error: "missing signature" }, 400);

  let event: Stripe.Event;
  try {
    const body = await req.text();
    event = stripe().webhooks.constructEvent(body, sig, secret);
  } catch (e) {
    return reply({ error: `invalid signature: ${errorMessage(e)}` }, 400);
  }
  if (!HANDLED.has(event.type)) return reply({ ignored: "event type" });
  if (!BY_CUSTOMER.has(event.type) && !isOurs(event.data.object)) return reply({ ignored: "other app" });

  const r = await processStripeEvent(event, {
    seen: async (id) => {
      const rows = await db().select({ id: schema.stripeEvents.id }).from(schema.stripeEvents).where(eq(schema.stripeEvents.id, id)).limit(1);
      return rows.length > 0;
    },
    handle,
    record: async (e) => {
      await db().insert(schema.stripeEvents).values({ id: e.id, type: e.type }).onConflictDoNothing();
    },
    onFailure: async (e, error) => {
      const message = errorMessage(error);
      await recordError("server", `stripe webhook ${e.type}: ${message}`, { eventId: e.id }, { route: ROUTE });
      await alertWebhookFailure(e, message, { notify: notifyOwner });
    },
    onRecordFailure: (e, error) =>
      recordError("server", `stripe webhook ${e.type}: handled, but the event id was not recorded: ${errorMessage(error)}`, { eventId: e.id }, { route: ROUTE, severity: "warn" }),
  });
  return reply(r.body, r.status);
}

async function handle(event: Stripe.Event): Promise<Handled> {
  switch (event.type) {
    case "charge.refunded":
      // A refund in full ends the subscription the charge paid for; a partial one only tells the owner.
      return (await chargeReversed(event.data.object, "refund")).result === "ignored" ? "ignored" : "handled";
    case "charge.dispute.created":
      return (await disputeOpened(event.data.object)).result === "ignored" ? "ignored" : "handled";
    default:
      await mirror(event);
      return "handled";
  }
}

/** Keep the subscription mirror in step with a subscription, checkout or invoice event. */
async function mirror(event: Stripe.Event): Promise<void> {
  switch (event.type) {
    case "checkout.session.completed": {
      const s = event.data.object;
      const userId = s.metadata?.userId || s.client_reference_id || null;
      const customerId = customerIdOf(s);
      if (customerId && userId) await db().update(schema.users).set({ stripeCustomerId: customerId }).where(eq(schema.users.id, userId));
      if (s.mode === "subscription" && s.subscription) {
        // The subscription also arrives as customer.subscription.created; a read here is a bonus the key may lack.
        const subId = typeof s.subscription === "string" ? s.subscription : s.subscription.id;
        const sub = await retrieveSubscription(subId, event.type);
        if (sub) await syncSubscription(sub);
      }
      return;
    }
    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.pending_update_applied": {
      // Read the subscription as it is now (events can arrive out of order); the payload when the key may not.
      const payload = event.data.object;
      const sub = (await retrieveSubscription(payload.id, event.type)) ?? payload;
      await syncSubscription(sub);
      return;
    }
    case "customer.subscription.deleted": {
      await syncSubscription(event.data.object);
      return;
    }
    case "customer.subscription.pending_update_expired": {
      // An upgrade never paid for (declined, 3-D Secure abandoned, no card): put back the waiting downgrade or the
      // cancellation it undid beforehand (lib/billing.ts upgradeNow), then mirror.
      const payload = event.data.object;
      const sub = (await retrieveSubscription(payload.id, event.type)) ?? payload;
      await restoreLapsedUpgrade(sub, "stripe pending update expired");
      return;
    }
    case "invoice.paid":
    case "invoice.payment_failed": {
      const inv = event.data.object;
      const subRef = inv.parent?.subscription_details?.subscription;
      const subId = typeof subRef === "string" ? subRef : (subRef?.id ?? null);
      if (subId) await syncFromInvoice(inv, subId, event.type);
      if (event.type === "invoice.payment_failed") await paymentFailed(inv, subId);
      return;
    }
    default:
      return;
  }
}

/** Mirror the subscription an invoice belongs to: read it fresh, or, without read permission, from the invoice. */
async function syncFromInvoice(inv: Stripe.Invoice, subId: string, type: "invoice.paid" | "invoice.payment_failed"): Promise<void> {
  const sub = await retrieveSubscription(subId, type);
  if (sub) {
    await syncSubscription(sub);
    return;
  }
  const where = eq(schema.subscriptions.id, subId);
  if (type === "invoice.paid") {
    // Paid: the subscription is live, and a renewal's lines carry the new period.
    const periodEnd = inv.lines?.data?.reduce<number | null>((a, l) => (l.period?.end && (!a || l.period.end > a) ? l.period.end : a), null);
    await db()
      .update(schema.subscriptions)
      .set({ status: "active", ...(periodEnd ? { currentPeriodEnd: new Date(periodEnd * 1000) } : {}), updatedAt: new Date() })
      .where(and(where, notInArray(schema.subscriptions.status, [...TERMINAL_STATUSES])));
    return;
  }
  // Failed: only a live subscription becomes past_due. A first invoice that fails leaves it "incomplete" (no access),
  // and past_due would wrongly unlock the plan.
  await db()
    .update(schema.subscriptions)
    .set({ status: "past_due", updatedAt: new Date() })
    .where(and(where, inArray(schema.subscriptions.status, ["active", "trialing"])));
}

/**
 * A charge failed: logged and the owner told. Stripe's own retries / dunning carry on. Never throws: the mirror is
 * already updated, and a failed notice must not make Stripe resend the event.
 */
async function paymentFailed(inv: Stripe.Invoice, subId: string | null): Promise<void> {
  try {
    await paymentFailedNotice(inv, subId);
  } catch (e) {
    console.warn(`[billing] payment-failed notice not sent: ${errorMessage(e)}`);
  }
}

async function paymentFailedNotice(inv: Stripe.Invoice, subId: string | null): Promise<void> {
  const meta = inv.parent?.subscription_details?.metadata ?? {};
  const amount = typeof inv.amount_due === "number" ? `${(inv.amount_due / 100).toFixed(2)} ${String(inv.currency ?? "usd").toUpperCase()}` : "unknown amount";
  const next = inv.next_payment_attempt ? new Date(inv.next_payment_attempt * 1000).toISOString() : "none scheduled";
  const data = { invoiceId: inv.id ?? null, subscriptionId: subId, userId: meta.userId ?? null, plan: meta.plan ?? null, attempt: inv.attempt_count ?? null };
  await logOps("billing", "warn", "invoice payment failed", data);
  await notifyOwner(
    "Payment failed",
    [
      `A PatronWire payment failed (${amount}${inv.billing_reason ? `, ${inv.billing_reason}` : ""}).`,
      `User: ${meta.userId ?? "unknown"} · plan: ${meta.plan ?? "unknown"} · subscription: ${subId ?? "none"}`,
      `Invoice: ${inv.id ?? "unknown"} · attempt ${inv.attempt_count ?? "?"} · next attempt: ${next}`,
      "Access continues while Stripe retries (past_due); it ends if every retry fails.",
    ].join("\n"),
  );
}
