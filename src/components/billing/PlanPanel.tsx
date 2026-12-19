"use client";
/**
 * The dashboard's plan section, ready to drop in (alerts-app: `<PlanPanel />` on /dashboard?tab=plan): the plan in
 * force, renewal or end date, a waiting downgrade, the trial; change plan (same review as /pricing), cancel at
 * period end or resume (with a confirmation), and Stripe's billing portal. Everything answers on tap.
 */
import { useState } from "react";
import { PAID_PLANS, PLANS, type Interval, type PaidPlanId } from "@/lib/plans";
import { changeTiming, intervalWord, planPrice, shortDate, usd } from "@/lib/billing/change";
import { PendingLink } from "@/components/ui/PendingLink";
import { useBillingStatus, forgetBillingStatus } from "./useBillingStatus";
import { postCancel } from "./billingClient";
import { ChangeConfirm } from "./ChangeConfirm";
import { PortalButton } from "./PortalButton";
import { PLAN_CHANGED_EVENT } from "./events";

export function PlanPanel({ className = "" }: { className?: string }) {
  const billing = useBillingStatus();
  const [changing, setChanging] = useState(false);
  const [pickInterval, setPickInterval] = useState<Interval | null>(null);
  const [target, setTarget] = useState<PaidPlanId | null>(null);
  const [cancelStep, setCancelStep] = useState<"idle" | "confirm" | "pending">("idle");
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [resumePending, setResumePending] = useState(false);

  if (!billing.ready) {
    return (
      <section className={`pane p-6 sm:p-8 ${className}`} aria-busy="true" aria-label="Your plan">
        <div className="skeleton h-4 w-24" />
        <div className="skeleton mt-4 h-9 w-48" />
        <div className="skeleton mt-3 h-4 w-72 max-w-full" />
        <div className="mt-6 flex gap-2">
          <div className="skeleton h-10 w-32 rounded-full" />
          <div className="skeleton h-10 w-36 rounded-full" />
        </div>
      </section>
    );
  }

  const st = billing.status;
  if (!st) {
    return (
      <section className={`pane p-6 sm:p-8 ${className}`} aria-label="Your plan">
        <p className="text-sm text-ink-2">{billing.failed ? "Couldn't load your plan." : "Sign in to see your plan."}</p>
        {billing.failed && (
          <button type="button" className="btn btn-ghost btn-sm mt-3" onClick={() => void billing.refresh()}>
            Try again
          </button>
        )}
      </section>
    );
  }

  const sub = st.subscription;
  const interval = pickInterval ?? sub?.interval ?? "month";

  // A change, cancel or resume went through: re-read the plan here, and tell the rest of the page. The dashboard keeps
  // its own copy of the plan for its limits; it re-reads it on PLAN_CHANGED_EVENT (components/billing/events.ts).
  const planChanged = async () => {
    forgetBillingStatus();
    await billing.refresh();
    window.dispatchEvent(new Event(PLAN_CHANGED_EVENT));
  };
  const renews = shortDate(sub?.currentPeriodEnd ?? null);
  const trialEnds = shortDate(st.trialEndsAt);

  const cancel = async (action: "cancel" | "resume") => {
    setCancelError(null);
    if (action === "cancel") setCancelStep("pending");
    else setResumePending(true);
    const r = await postCancel(action);
    setResumePending(false);
    if (!r.ok) {
      setCancelStep(action === "cancel" ? "confirm" : "idle");
      setCancelError(r.message);
      return;
    }
    setCancelStep("idle");
    await planChanged();
  };

  return (
    <section className={`pane p-6 sm:p-8 ${className}`} aria-labelledby="plan-panel-title">
      <p className="eyebrow">Your plan</p>
      <h2 id="plan-panel-title" className="h2 mt-2">
        {PLANS[st.plan].name}
        {!sub && trialEnds && st.plan === "pro" ? <span className="text-ink-3"> trial</span> : null}
      </h2>

      <div className="mt-3 space-y-1 text-sm text-ink-2">
        {sub ? (
          <>
            <p>
              <span className="num text-ink">{usd(planPrice(sub.plan, sub.interval))}</span> billed {intervalWord(sub.interval)}
              {renews ? (
                <>
                  {" · "}
                  {sub.cancelAtPeriodEnd ? "ends on " : "renews on "}
                  <span className="num text-ink">{renews}</span>
                </>
              ) : null}
            </p>
            {sub.status === "past_due" && <p className="text-warn">Your last payment didn&rsquo;t go through. Stripe is retrying; update your card under Manage billing.</p>}
            {sub.nextPlan && <p>Switching to {PLANS[sub.nextPlan].name} on {renews ?? "your renewal date"}.</p>}
            {sub.cancelAtPeriodEnd && <p>Your plan won&rsquo;t renew. After {renews ?? "this period"} your account moves to Free.</p>}
          </>
        ) : trialEnds ? (
          <p>Pro is free until {trialEnds}. Then your account moves to Free unless you choose a plan. No card on file, so nothing is charged.</p>
        ) : (
          <p>The feed runs {PLANS.free.limits.feedDelayDays} days behind and alerts come as a weekly digest. Upgrade for live data and instant alerts.</p>
        )}
      </div>

      <div className="mt-6 flex flex-wrap items-center gap-2">
        {!sub ? (
          <PendingLink href="/pricing" className="btn btn-primary">
            {trialEnds ? "Keep Pro after the trial" : "Choose a plan"}
          </PendingLink>
        ) : (
          <button type="button" className="btn btn-ink btn-sm" aria-expanded={changing} onClick={() => { setChanging((v) => !v); setTarget(null); }}>
            Change plan
          </button>
        )}
        {st.canManageBilling && <PortalButton />}
        {sub && !sub.cancelAtPeriodEnd && cancelStep === "idle" && (
          <button type="button" className="btn btn-quiet btn-sm" onClick={() => setCancelStep("confirm")}>
            Cancel plan
          </button>
        )}
        {sub && sub.cancelAtPeriodEnd && (
          <button type="button" className="btn btn-ghost btn-sm" data-pending={resumePending || undefined} onClick={() => void cancel("resume")}>
            {resumePending ? "Resuming" : "Resume plan"}
          </button>
        )}
      </div>

      {sub && cancelStep !== "idle" && (
        <div className="pane-2 mt-4 p-4 text-sm leading-relaxed text-ink-2" role="group" aria-label="Cancel plan">
          <p>
            Cancel {PLANS[sub.plan].name}? It keeps working until {renews ?? "the end of this period"}, then your account moves to Free. Nothing more is charged.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" className="btn btn-ink btn-sm" data-pending={cancelStep === "pending" || undefined} onClick={() => void cancel("cancel")}>
              {cancelStep === "pending" ? "Cancelling" : "Cancel plan"}
            </button>
            <button type="button" className="btn btn-quiet btn-sm" disabled={cancelStep === "pending"} onClick={() => setCancelStep("idle")}>
              Keep my plan
            </button>
          </div>
        </div>
      )}
      {cancelError && (
        <p role="alert" className="mt-3 text-sm text-bad">
          {cancelError}
        </p>
      )}

      {sub && changing && (
        <div className="mt-5 border-t border-line pt-5">
          <div role="group" aria-label="Billing interval" className="inline-flex gap-1 rounded-full border border-line bg-fill-1 p-1">
            {(["month", "year"] as Interval[]).map((i) => (
              <button key={i} type="button" className="chip border-transparent" aria-pressed={interval === i} onClick={() => { setPickInterval(i); setTarget(null); }}>
                {i === "month" ? "Monthly" : "Yearly"}
              </button>
            ))}
          </div>
          <div className="mt-4 grid gap-3 sm:grid-cols-3">
            {PAID_PLANS.map((p) => {
              const timing = changeTiming({ plan: sub.plan, interval: sub.interval }, { plan: p, interval }, sub.nextPlan);
              const current = timing === "same";
              return (
                <button
                  key={p}
                  type="button"
                  disabled={current}
                  aria-pressed={target === p}
                  onClick={() => setTarget(target === p ? null : p)}
                  className={`card p-4 text-left transition ${target === p ? "border-[var(--ink)]" : ""} ${current ? "opacity-60" : "lift"}`}
                >
                  <span className="block font-semibold">{PLANS[p].name}</span>
                  <span className="mt-1 block text-sm text-ink-2">
                    <span className="num">{usd(planPrice(p, interval))}</span>/{interval}
                  </span>
                  {current && <span className="mt-1 block text-xs text-ink-3">Current plan</span>}
                </button>
              );
            })}
          </div>
          {target && (
            <ChangeConfirm
              key={`${target}/${interval}`}
              current={sub}
              to={{ plan: target, interval }}
              onClose={() => { setTarget(null); setChanging(false); }}
              onChanged={planChanged}
              onRefresh={billing.refresh}
            />
          )}
        </div>
      )}
    </section>
  );
}
