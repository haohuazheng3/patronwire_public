"use client";
/** A plan's price for the chosen interval, with the other interval as plain text underneath (both always in HTML). */
import { PLANS, type PlanId } from "@/lib/plans";
import { monthsFree, usd, yearlyPerMonth } from "@/lib/billing/change";
import { usePricing } from "./PricingContext";

export function PriceTag({ plan }: { plan: PlanId }) {
  const { interval } = usePricing();
  if (plan === "free") {
    return (
      <div>
        <p className="flex items-baseline gap-1.5">
          <span className="num text-[2.6rem] font-semibold leading-none tracking-tight">$0</span>
          <span className="text-sm text-ink-3">forever</span>
        </p>
        <p className="mt-2 text-xs text-ink-3">No card needed</p>
      </div>
    );
  }
  const p = PLANS[plan];
  const free = monthsFree(plan);
  return (
    <div>
      {interval === "month" ? (
        <p className="flex items-baseline gap-1.5">
          <span className="num text-[2.6rem] font-semibold leading-none tracking-tight">{usd(p.monthly)}</span>
          <span className="text-sm text-ink-3">/ month</span>
        </p>
      ) : (
        <p className="flex items-baseline gap-1.5">
          <span className="num text-[2.6rem] font-semibold leading-none tracking-tight">{usd(p.yearly)}</span>
          <span className="text-sm text-ink-3">/ year</span>
        </p>
      )}
      <p className="mt-2 text-xs text-ink-3">
        {interval === "month" ? (
          <>
            or <span className="num">{usd(p.yearly)}</span>/year{free > 0 ? <> ({free} months free)</> : null}
          </>
        ) : (
          <>
            <span className="num">{usd(yearlyPerMonth(plan))}</span>/month billed yearly · or <span className="num">{usd(p.monthly)}</span> monthly
          </>
        )}
      </p>
    </div>
  );
}
