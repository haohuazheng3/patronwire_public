/**
 * What an upgrade undoes before it is paid for, and putting it back when it never is (pure; lib/billing.ts
 * changePlan and the webhook do the I/O).
 *
 * An upgrade that starts now is a pending update (payment_behavior=pending_if_incomplete): the new price only takes
 * hold once its invoice is paid, and Stripe drops the update when the bank declines or 3-D Secure is never finished
 * (customer.subscription.pending_update_expired, within ~23 hours). Two things must happen before that request:
 *  - a downgrade waiting for the renewal goes back to the price paid for this period (nothing charged), so the
 *    proration counts from what was actually paid;
 *  - a portal cancellation (cancel_at) is taken back: a pending update can carry cancel_at_period_end but not
 *    cancel_at.
 * Both are remembered on the subscription (metadata restore_*), and the upgrade request itself clears that memory
 * (its metadata only applies once it is paid). So restore_* still being there with no pending update means the
 * upgrade failed or lapsed, and what it undid is put back.
 */
import { isPaidPlan, planRank, type PaidPlanId } from "../plans";
import { envPriceLookup, planFromPrice, priceIdFor, type PriceLike, type PriceLookup } from "./core";

export const RESTORE_KEYS = ["restore_plan", "restore_until", "restore_cancel_at"] as const;
type RestoreKey = (typeof RESTORE_KEYS)[number];
export type RestoreMeta = Record<RestoreKey, string>;

/** Metadata that forgets any restore memory (Stripe unsets a key given ""). */
export const NO_RESTORE: RestoreMeta = Object.freeze({ restore_plan: "", restore_until: "", restore_cancel_at: "" }) as RestoreMeta;

/** What to remember before an upgrade request: the waiting downgrade and a portal cancellation it takes back. */
export function restoreMemory(opts: { waiting: PaidPlanId | null; periodEnd: number | null | undefined; cancelAt: number | null | undefined }): RestoreMeta {
  const m: RestoreMeta = { ...NO_RESTORE };
  if (opts.waiting && opts.periodEnd) {
    m.restore_plan = opts.waiting;
    m.restore_until = String(opts.periodEnd);
  }
  if (opts.cancelAt != null) m.restore_cancel_at = String(opts.cancelAt);
  return m;
}

export interface RestoreSource {
  metadata?: Record<string, string> | null;
  cancel_at?: number | null;
  cancel_at_period_end?: boolean | null;
  pending_update?: unknown;
  items?: { data?: Array<{ id?: string; current_period_end?: number | null; price?: PriceLike | null }> } | null;
}

export interface RestoreUpdate {
  items?: Array<{ id: string; price: string }>;
  proration_behavior?: "none";
  cancel_at?: number;
  metadata: Record<string, string>;
}

/**
 * The update that puts back what a failed or lapsed upgrade undid, or null when there is nothing to do (no memory,
 * or the upgrade is still waiting for the bank). The waiting downgrade comes back only within the same period it
 * was set for; a cancellation only if its time is still ahead. Either way the memory is cleared.
 */
export function restoreUpdate(sub: RestoreSource, nowSec: number, lookup: PriceLookup = envPriceLookup): RestoreUpdate | null {
  const meta = sub.metadata ?? {};
  if (!RESTORE_KEYS.some((k) => meta[k])) return null;
  if (sub.pending_update) return null;
  const out: RestoreUpdate = { metadata: { ...NO_RESTORE } };

  const item = sub.items?.data?.[0];
  const priced = planFromPrice(item?.price, lookup, meta);
  const waiting = meta.restore_plan;
  const until = Number(meta.restore_until);
  if (item?.id && priced && isPaidPlan(waiting) && item.current_period_end && until === item.current_period_end && planRank(waiting) < planRank(priced.plan)) {
    out.items = [{ id: item.id, price: priceIdFor(waiting, priced.interval, lookup) }];
    out.proration_behavior = "none";
    Object.assign(out.metadata, { plan: waiting, interval: priced.interval, paid_plan: priced.plan, paid_until: String(until) });
  }

  const cancelAt = Number(meta.restore_cancel_at);
  if (meta.restore_cancel_at && Number.isFinite(cancelAt) && cancelAt > nowSec && sub.cancel_at == null && !sub.cancel_at_period_end) {
    out.cancel_at = cancelAt;
  }
  return out;
}

export interface MissedRestore {
  /** The downgrade that was waiting: the subscription renewed on the higher plan instead. */
  downgrade: PaidPlanId | null;
  /** When the portal cancellation was due (unix seconds): the subscription renewed instead of ending. */
  cancelAt: number | null;
}

/**
 * What restoreUpdate can no longer put back because the renewal came first. A pending update made in the last day of
 * a period lapses at the period end (Stripe: expires_at is the period end when that is under 23 hours away), so the
 * subscription has already renewed on what the upgrade's preparation left in place: the paid plan's price (not the
 * waiting downgrade), without the cancellation. That renewal charged the person for something they had called off;
 * the caller tells the owner, to refund or adjust it by hand. null when nothing was missed (or the upgrade is still
 * waiting for the bank, or went through).
 */
export function missedRestore(sub: RestoreSource, nowSec: number, lookup: PriceLookup = envPriceLookup): MissedRestore | null {
  const meta = sub.metadata ?? {};
  if (!RESTORE_KEYS.some((k) => meta[k])) return null;
  if (sub.pending_update) return null;
  const out: MissedRestore = { downgrade: null, cancelAt: null };

  const item = sub.items?.data?.[0];
  const priced = planFromPrice(item?.price, lookup, meta);
  const waiting = meta.restore_plan;
  const until = Number(meta.restore_until);
  if (priced && isPaidPlan(waiting) && Number.isFinite(until) && until > 0 && item?.current_period_end && item.current_period_end > until && planRank(waiting) < planRank(priced.plan)) {
    out.downgrade = waiting;
  }

  const cancelAt = Number(meta.restore_cancel_at);
  if (meta.restore_cancel_at && Number.isFinite(cancelAt) && cancelAt <= nowSec && sub.cancel_at == null && !sub.cancel_at_period_end) {
    out.cancelAt = cancelAt;
  }
  return out.downgrade || out.cancelAt != null ? out : null;
}
