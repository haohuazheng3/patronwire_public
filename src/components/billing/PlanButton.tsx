"use client";
/**
 * A plan card's action on /pricing.
 *  - Signed out: a link that opens the sign-in sheet and comes back to /pricing?plan=…&interval=…, where checkout
 *    continues by itself (PricingIntents).
 *  - Signed in, no paid plan: POST /api/billing/checkout, then off to Stripe (the button stays lit until it goes;
 *    a second tap meanwhile does nothing — PricingContext lets one request through at a time).
 *  - Signed in with a paid plan: the current one says so; another opens the change review in place.
 */
import { PLANS, planRank, type PaidPlanId, type PlanId } from "@/lib/plans";
import { changeTiming, intervalWord, shortDate } from "@/lib/billing/change";
import { signInHref } from "@/components/auth/signInState";
import { PendingLink } from "@/components/ui/PendingLink";
import { usePricing } from "./PricingContext";
import { pricingNext } from "./promo";
import { ChangeConfirm } from "./ChangeConfirm";

const note = "mt-2 text-center text-xs leading-relaxed text-ink-3";

export function PlanButton({ plan }: { plan: PlanId }) {
  return plan === "free" ? <FreeAction /> : <PaidAction plan={plan} />;
}

function FreeAction() {
  const { billing } = usePricing();
  if (billing.signedIn !== true) {
    return (
      <a href={signInHref("/dashboard")} className="btn btn-ghost w-full">
        Start free
      </a>
    );
  }
  const st = billing.status;
  if (st?.subscription) {
    return (
      <>
        <PendingLink href="/dashboard?tab=plan" className="btn btn-ghost w-full">
          Manage plan
        </PendingLink>
        <p className={note}>Cancel anytime: your plan runs to the end of the period you paid for, then Free.</p>
      </>
    );
  }
  const trialEnds = shortDate(st?.trialEndsAt ?? null);
  return (
    <>
      {trialEnds ? (
        <PendingLink href="/dashboard" className="btn btn-ghost w-full">
          Go to dashboard
        </PendingLink>
      ) : (
        <span className="btn btn-ghost w-full" aria-disabled="true">
          Current plan
        </span>
      )}
      {trialEnds && <p className={note}>You&rsquo;re on the Pro trial until {trialEnds}. Then Free, unless you choose a plan.</p>}
    </>
  );
}

function PaidAction({ plan }: { plan: PaidPlanId }) {
  const { interval, billing, checkout, checkingOut, checkoutError, reviewing, setReviewing, promo } = usePricing();
  const name = PLANS[plan].name;
  const pick = { plan, interval };
  const lead = plan === "pro";
  const err = checkoutError?.plan === plan && !checkoutError.auto ? checkoutError.message : null;

  // Signed out, or Clerk still loading: the link works either way (signed in, the sheet just passes through).
  if (billing.signedIn !== true) {
    return (
      <a href={signInHref(pricingNext(pick, promo))} className={`btn ${lead ? "btn-primary" : "btn-ghost"} w-full`}>
        Get {name}
      </a>
    );
  }

  const sub = billing.status?.subscription ?? null;
  if (!sub) {
    const pending = checkingOut?.plan === plan;
    const trialEnds = shortDate(billing.status?.trialEndsAt ?? null);
    return (
      <>
        <button
          type="button"
          className={`btn ${lead ? "btn-primary" : "btn-ghost"} w-full`}
          data-pending={pending || undefined}
          aria-busy={pending}
          onClick={() => {
            if (!checkingOut) void checkout(pick);
          }}
        >
          {pending ? "Opening checkout" : `Get ${name}`}
        </button>
        {lead && trialEnds && <p className={note}>You&rsquo;re on the free Pro trial until {trialEnds}. Subscribe to keep Pro after that.</p>}
        {err && (
          <p role="alert" className="mt-2 text-center text-sm text-bad">
            {err}
          </p>
        )}
      </>
    );
  }

  const timing = changeTiming({ plan: sub.plan, interval: sub.interval }, pick, sub.nextPlan);
  if (timing === "same") {
    return (
      <>
        <span className="btn btn-ghost w-full" aria-disabled="true">
          Current plan
        </span>
        <p className={note}>
          <PendingLink href="/dashboard?tab=plan" className="underline underline-offset-4 hover:text-ink">
            Manage plan
          </PendingLink>
        </p>
      </>
    );
  }
  if (sub.nextPlan === plan && sub.interval === interval) {
    return (
      <>
        <span className="btn btn-ghost w-full" aria-disabled="true">
          Starts {shortDate(sub.currentPeriodEnd) ?? "at renewal"}
        </span>
        <p className={note}>Scheduled switch from {PLANS[sub.plan].name}.</p>
      </>
    );
  }
  const label =
    timing === "undo"
      ? `Keep ${name}`
      : sub.plan === plan
        ? `Switch to ${intervalWord(interval)}`
        : planRank(plan) > planRank(sub.plan)
          ? `Upgrade to ${name}`
          : `Switch to ${name}`;
  const open = reviewing === plan;
  return (
    <>
      <button type="button" className="btn btn-ghost w-full" aria-expanded={open} onClick={() => setReviewing(open ? null : plan)}>
        {label}
      </button>
      {open && <ChangeConfirm current={sub} to={pick} onClose={() => setReviewing(null)} onChanged={billing.refresh} />}
    </>
  );
}
