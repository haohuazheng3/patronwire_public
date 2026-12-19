"use client";
/**
 * Review-and-confirm for switching a live subscription (pricing cards and the dashboard's plan panel). Says what
 * happens and when before anything changes: upgrades start now with a prorated charge, downgrades at renewal with
 * nothing refunded, yearly → monthly is explained instead of attempted (lib/billing/change.ts).
 */
import { useState } from "react";
import { PLANS, planRank } from "@/lib/plans";
import { REFUSAL_COPY, changeTiming, intervalWord, pickLabel, planPrice, shortDate, usd, type PlanPick } from "@/lib/billing/change";
import type { BillingStatus } from "@/lib/billing/types";
import { postChange } from "./billingClient";
import { forgetBillingStatus } from "./useBillingStatus";
import { PortalButton } from "./PortalButton";

type Sub = NonNullable<BillingStatus["subscription"]>;

export function ChangeConfirm({
  current,
  to,
  onClose,
  onChanged,
  onRefresh,
}: {
  current: Sub;
  to: PlanPick;
  onClose: () => void;
  /** The change went through. */
  onChanged: () => void | Promise<unknown>;
  /** Re-read the plan after a change that waits or failed (defaults to onChanged). */
  onRefresh?: () => void | Promise<unknown>;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<{ message: string; url?: string | null } | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const timing = changeTiming({ plan: current.plan, interval: current.interval }, to, current.nextPlan);
  const renews = shortDate(current.currentPeriodEnd);
  const target = pickLabel(to);
  const price = `${usd(planPrice(to.plan, to.interval))}/${to.interval}`;

  const confirm = async () => {
    if (pending) return;
    setPending(true);
    setError(null);
    const r = await postChange(to);
    setPending(false);
    if (!r.ok) {
      setError({ message: r.message, url: r.url });
      // Waiting for the bank, or failed part-way: what is in force may differ from what the panel shows (a waiting
      // downgrade or a cancellation taken back meanwhile). Read it again; the message stays.
      if (r.status === 409 || r.status >= 500) {
        forgetBillingStatus();
        void (onRefresh ?? onChanged)();
      }
      return;
    }
    forgetBillingStatus();
    const starts = shortDate(r.startsAt ?? null);
    setDone(r.effective === "now" ? (timing === "undo" ? `You're staying on ${PLANS[to.plan].name}.` : `Done. You're on ${target} now.`) : `Scheduled. ${target} starts on ${starts ?? "your renewal date"}.`);
    await onChanged();
  };

  if (done) {
    return (
      <div className="pane-2 mt-3 p-4 text-sm" role="status">
        <p className="font-medium text-ink">{done}</p>
        <button type="button" className="mt-2 text-ink-2 underline underline-offset-4 hover:text-ink" onClick={onClose}>
          Close
        </button>
      </div>
    );
  }

  if (timing === "same") return null;

  if (timing === "unsupported") {
    return (
      <div className="pane-2 mt-3 p-4 text-sm leading-relaxed text-ink-2">
        <p>{REFUSAL_COPY.unsupported}</p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <PortalButton className="btn btn-ink btn-sm" />
          <button type="button" className="btn btn-quiet btn-sm" onClick={onClose}>
            Not now
          </button>
        </div>
      </div>
    );
  }

  const upgrade = planRank(to.plan) > planRank(current.plan);
  let what: string;
  let cta: string;
  if (timing === "undo") {
    what = `Stay on ${pickLabel({ plan: current.plan, interval: current.interval })}: the switch to ${PLANS[current.nextPlan ?? to.plan].name}${renews ? ` on ${renews}` : ""} is called off. Nothing is charged.`;
    cta = `Keep ${PLANS[to.plan].name}`;
  } else if (timing === "now") {
    what =
      current.interval === "month" && to.interval === "year"
        ? `${target} starts today. Stripe charges ${usd(planPrice(to.plan, "year"))} for the year, minus a credit for the unused part of this month.`
        : `${target} starts today. Stripe charges the difference for the rest of this billing period to your card on file, then ${price}${renews ? ` from ${renews}` : ""}.`;
    cta = upgrade ? "Upgrade now" : `Switch to ${intervalWord(to.interval)} now`;
  } else {
    what = `${target} starts${renews ? ` on ${renews}` : " at your next renewal"}, at ${price}. You keep ${PLANS[current.plan].name} until then; nothing is refunded for the rest of this period.`;
    cta = renews ? `Switch on ${renews}` : "Switch at renewal";
  }

  return (
    <div className="pane-2 mt-3 p-4 text-sm leading-relaxed text-ink-2">
      <p>{what}</p>
      {timing === "now" && current.nextPlan && <p className="mt-2 text-ink-3">This also calls off the switch to {PLANS[current.nextPlan].name}.</p>}
      {current.cancelAtPeriodEnd && <p className="mt-2 text-ink-3">This also turns renewal back on.</p>}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button type="button" className="btn btn-primary btn-sm" data-pending={pending || undefined} aria-busy={pending} onClick={() => void confirm()}>
          {pending ? "Changing plan" : cta}
        </button>
        <button type="button" className="btn btn-quiet btn-sm" disabled={pending} onClick={onClose}>
          Cancel
        </button>
      </div>
      {error && (
        <p role="alert" className="mt-2 text-bad">
          {error.message}{" "}
          {error.url && (
            <a className="font-semibold underline underline-offset-4" href={error.url}>
              Finish in billing
            </a>
          )}
        </p>
      )}
    </div>
  );
}
