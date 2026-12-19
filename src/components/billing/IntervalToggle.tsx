"use client";
/**
 * Monthly / yearly switch. Progressive enhancement: without JavaScript every card already shows both prices as text,
 * so this only changes which one leads and which interval the buttons buy.
 */
import { PAID_PLANS } from "@/lib/plans";
import { monthsFree } from "@/lib/billing/change";
import { usePricing } from "./PricingContext";

const SAVE = Math.max(...PAID_PLANS.map(monthsFree));

export function IntervalToggle({ className = "" }: { className?: string }) {
  const { interval, setInterval } = usePricing();
  return (
    <div role="group" aria-label="Billing interval" className={`inline-flex items-center gap-1 rounded-full border border-line bg-fill-1 p-1 ${className}`}>
      <button type="button" className="chip border-transparent" aria-pressed={interval === "month"} onClick={() => setInterval("month")}>
        Monthly
      </button>
      <button type="button" className="chip border-transparent" aria-pressed={interval === "year"} onClick={() => setInterval("year")}>
        Yearly
        {SAVE > 0 && (
          <span
            className={`rounded-full px-2 py-0.5 text-[0.7rem] font-semibold ${
              interval === "year" ? "bg-[color-mix(in_srgb,var(--on-ink)_20%,transparent)] text-on-ink" : "bg-accent-soft text-accent-text"
            }`}
          >
            {SAVE} months free
          </span>
        )}
      </button>
    </div>
  );
}
