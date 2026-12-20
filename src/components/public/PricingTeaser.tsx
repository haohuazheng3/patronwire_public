/** Four plans from lib/plans.ts, prices as plain HTML text (answer engines read them; never images). */
import { PendingLink } from "@/components/ui/PendingLink";
import { PLANS, PLAN_ORDER, REVERSE_TRIAL_DAYS } from "@/lib/plans";

export function PricingTeaser() {
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      {PLAN_ORDER.map((id) => {
        const p = PLANS[id];
        const featured = id === "pro";
        return (
          <div key={id} className={`card flex flex-col p-5 ${featured ? "ring-2 ring-[var(--ink)]" : ""}`}>
            <div className="flex items-center justify-between">
              <p className="font-semibold text-ink">{p.name}</p>
              {featured && <span className="chip chip-static !px-2 !py-0.5 !text-[.68rem]">Our pick</span>}
            </div>
            <p className="mt-3">
              <span className="num text-3xl text-ink">${p.monthly}</span>
              <span className="text-sm text-ink-3">{p.monthly === 0 ? " forever" : " / month"}</span>
            </p>
            <p className="mt-1 text-xs text-ink-3">{p.yearly > 0 ? `or $${p.yearly} / year` : "No card needed"}</p>
            <p className="mt-3 text-sm leading-relaxed text-ink-2">{p.tagline}</p>
            <ul className="mt-4 space-y-1.5 text-sm text-ink-2">
              {p.highlights.slice(0, 3).map((h) => (
                <li key={h} className="flex gap-2">
                  <span aria-hidden="true" className="mt-2 h-1 w-1 shrink-0 rounded-full bg-[var(--ink-3)]" />
                  <span>{h}</span>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
      <p className="text-sm text-ink-3 sm:col-span-2 lg:col-span-4">
        New accounts get {REVERSE_TRIAL_DAYS} days of Pro, no card needed. <PendingLink href="/pricing" className="font-medium text-ink underline decoration-line-2 underline-offset-4">Compare every plan</PendingLink>
      </p>
    </div>
  );
}
