/**
 * Money that came back: a refunded charge, or one the cardholder disputes. The plan it paid for ends at once — the
 * refund policy promises the money back, not the plan for free — and the owner is told.
 *
 * The rules here have no database or network of their own (lib/billing.ts supplies them; tests supply fakes).
 *  - A charge is ours only if its Stripe customer belongs to one of our users. Charges and disputes carry no
 *    metadata.app, and the Stripe account is shared with sibling products.
 *  - A refund in full, or any dispute, cancels the subscription the charge paid for, now, on Stripe. A partial
 *    refund changes nothing; the owner is told.
 *  - Which subscription: the one on the charge's invoice when Stripe will say (the key may lack the permission),
 *    otherwise the person's only subscription whose paid period covers the charge. If more than one could be it,
 *    or Stripe says the charge paid for no subscription at all, nothing is cancelled and the owner decides: ending
 *    a paying member's plan by mistake is the worse error.
 */

export interface ChargeLike {
  id: string;
  /** Smallest currency unit (cents). */
  amount: number;
  amount_refunded: number;
  currency?: string | null;
  /** Unix seconds. */
  created: number;
  disputed?: boolean | null;
  customer?: string | { id: string } | null;
  payment_intent?: string | { id: string } | null;
}

export type ReversalKind = "refund" | "dispute";

/** The whole charge went back (a charge of nothing cannot be refunded). */
export function isFullRefund(c: Pick<ChargeLike, "amount" | "amount_refunded">): boolean {
  return c.amount > 0 && c.amount_refunded >= c.amount;
}

/** What reconciliation looks for on a subscription's last payment: a dispute first, then a refund in full. */
export function reversalOf(c: Pick<ChargeLike, "amount" | "amount_refunded" | "disputed">): ReversalKind | null {
  if (c.disputed) return "dispute";
  return isFullRefund(c) ? "refund" : null;
}

export interface OwnedSubscription {
  id: string;
  status: string;
  currentPeriodEnd: Date | null;
}

export type ChargeOwner = { kind: "one"; row: OwnedSubscription } | { kind: "none" } | { kind: "several"; ids: string[] };

/**
 * The subscription a charge paid for, judged from our own rows: one whose paid period had not ended when the charge
 * was made (a subscription that ended earlier cannot have been billed later). Rows of any status count, because a
 * subscription cancelled by hand just before its refund is still the one the charge belongs to — leaving it out
 * would point at whatever other subscription the person has.
 */
export function chargeOwner(chargeCreatedSec: number, rows: readonly OwnedSubscription[]): ChargeOwner {
  const at = chargeCreatedSec * 1000;
  const could = rows.filter((r) => !r.currentPeriodEnd || r.currentPeriodEnd.getTime() >= at);
  if (could.length === 0) return { kind: "none" };
  if (could.length === 1) return { kind: "one", row: could[0] };
  return { kind: "several", ids: could.map((r) => r.id) };
}

/** What cancelling on Stripe came to. */
export type CancelResult =
  | "canceled"
  /** It had ended already; only the mirror was brought up to date. */
  | "ended"
  /** The key may not read or cancel subscriptions: nothing was changed. */
  | "denied"
  /** Not a PatronWire subscription: left alone. */
  | "foreign";

export interface ReversalDeps {
  /** The user whose Stripe customer this is, or null (another app's customer). */
  userByCustomer(customerId: string): Promise<{ id: string } | null>;
  /** Every subscription row of the user, whatever its status. */
  subscriptionsOf(userId: string): Promise<OwnedSubscription[]>;
  /**
   * The subscription on the charge's invoice: its id, null when the charge is not for a subscription, undefined
   * when Stripe will not say (no permission to read invoices).
   */
  subscriptionOfCharge(charge: ChargeLike): Promise<string | null | undefined>;
  /** Cancel now on Stripe (no proration, no final invoice) and mirror the result. */
  cancelNow(subscriptionId: string): Promise<CancelResult>;
  notify(subject: string, text: string): Promise<void>;
  log(level: "info" | "warn", message: string, data: Record<string, unknown>): Promise<void>;
}

export type ReversalOutcome =
  /** Not one of our customers: nothing done, nobody told. */
  | { result: "ignored" }
  /** A partial refund: the plan stays. */
  | { result: "partial"; userId: string }
  | { result: "revoked"; userId: string; subscriptionId: string }
  /** The subscription had already ended. */
  | { result: "ended"; userId: string; subscriptionId: string }
  /** Could not be cancelled automatically (permission): the owner must. */
  | { result: "manual"; userId: string; subscriptionId: string }
  /** No single subscription could be matched: the owner decides. */
  | { result: "unmatched"; userId: string; candidates: string[] };

export interface ReversalOptions {
  /** The subscription the charge is known to have paid for (reconciliation read it from the invoice itself). */
  subscriptionId?: string;
  /**
   * Reconciliation runs every day and would meet the same charge again: it stays silent about what needs no action
   * (an already ended subscription) and about what it cannot match, and speaks only when it changed something or
   * could not.
   */
  quiet?: boolean;
}

export function money(cents: number, currency: string | null | undefined): string {
  return `${(cents / 100).toFixed(2)} ${String(currency ?? "usd").toUpperCase()}`;
}

function customerOf(c: ChargeLike): string | null {
  if (!c.customer) return null;
  return typeof c.customer === "string" ? c.customer : (c.customer.id ?? null);
}

/**
 * Act on a refunded or disputed charge. Idempotent: a second run finds the subscription ended and changes nothing.
 * Throws only what `cancelNow` throws (a Stripe or database failure worth retrying).
 */
export async function reverseCharge(charge: ChargeLike, kind: ReversalKind, deps: ReversalDeps, opts: ReversalOptions = {}): Promise<ReversalOutcome> {
  const customerId = customerOf(charge);
  if (!customerId) return { result: "ignored" };
  const user = await deps.userByCustomer(customerId);
  if (!user) return { result: "ignored" };

  const what = `Charge ${charge.id} (${money(charge.amount, charge.currency)}) of user ${user.id}`;
  const base = { chargeId: charge.id, userId: user.id, kind };

  if (kind === "refund" && !isFullRefund(charge)) {
    await deps.log("info", "partial refund: plan unchanged", { ...base, refunded: charge.amount_refunded, amount: charge.amount });
    await deps.notify(
      "Partial refund recorded",
      [
        `${what} was refunded in part: ${money(charge.amount_refunded, charge.currency)} went back.`,
        "The plan is unchanged and the subscription keeps renewing. Refund the rest, or cancel it in Stripe, if the plan should end.",
      ].join("\n"),
    );
    return { result: "partial", userId: user.id };
  }

  const happened = kind === "dispute" ? "is disputed by the cardholder" : "was refunded in full";
  const disputeNote = kind === "dispute" ? ["Answer the dispute in the Stripe dashboard before its deadline; an unanswered dispute is lost."] : [];

  let subscriptionId = opts.subscriptionId ?? null;
  if (!subscriptionId) {
    const onInvoice = await deps.subscriptionOfCharge(charge);
    if (typeof onInvoice === "string") subscriptionId = onInvoice;
    else {
      // Stripe will not say (undefined): judge from our own rows. Stripe says the charge paid for no subscription
      // (null, a one-off invoice): then no subscription ends with it, whatever the person has.
      const owner: ChargeOwner = onInvoice === null ? { kind: "none" } : chargeOwner(charge.created, await deps.subscriptionsOf(user.id));
      if (owner.kind === "one") subscriptionId = owner.row.id;
      else {
        const candidates = owner.kind === "several" ? owner.ids : [];
        // Reconciliation meets the same charge every day until the period ends: not a warning each time.
        await deps.log(opts.quiet ? "info" : "warn", `${kind}: no single subscription matches the charge`, { ...base, candidates });
        if (!opts.quiet) {
          await deps.notify(
            kind === "dispute" ? "Dispute opened: check the subscription" : "Refund in full: check the subscription",
            [
              `${what} ${happened}.`,
              candidates.length
                ? `It could belong to more than one subscription (${candidates.join(", ")}), so none was cancelled.`
                : "No subscription of theirs matches it, so nothing was cancelled.",
              "If a plan should end with it, cancel that subscription in Stripe; the site follows within moments.",
              ...disputeNote,
            ].join("\n"),
          );
        }
        return { result: "unmatched", userId: user.id, candidates };
      }
    }
  }

  const done = await deps.cancelNow(subscriptionId);
  if (done === "foreign") return { result: "ignored" };
  const data = { ...base, subscriptionId };

  if (done === "denied") {
    await deps.log("warn", `${kind}: the subscription could not be cancelled automatically`, data);
    await deps.notify(
      kind === "dispute" ? "Dispute opened: cancel the subscription by hand" : "Refund in full: cancel the subscription by hand",
      [
        `${what} ${happened}, but subscription ${subscriptionId} could not be cancelled from the site (the Stripe key may not).`,
        "It still grants the plan and will renew. Cancel it in Stripe now; the site follows within moments.",
        ...disputeNote,
      ].join("\n"),
    );
    return { result: "manual", userId: user.id, subscriptionId };
  }

  if (done === "ended") {
    await deps.log("info", `${kind}: the subscription had already ended`, data);
    if (!opts.quiet) {
      await deps.notify(
        kind === "dispute" ? "Dispute opened" : "Refund in full recorded",
        [`${what} ${happened}.`, `Subscription ${subscriptionId} had already ended, so nothing changed.`, ...disputeNote].join("\n"),
      );
    }
    return { result: "ended", userId: user.id, subscriptionId };
  }

  await deps.log("warn", `${kind}: subscription cancelled and plan switched off`, data);
  await deps.notify(
    kind === "dispute" ? "Dispute opened: subscription cancelled" : "Refund in full: subscription cancelled",
    [
      `${what} ${happened}.`,
      `Subscription ${subscriptionId} was cancelled on Stripe at once and their plan here is switched off. Nothing more will be charged.`,
      ...disputeNote,
    ].join("\n"),
  );
  return { result: "revoked", userId: user.id, subscriptionId };
}
