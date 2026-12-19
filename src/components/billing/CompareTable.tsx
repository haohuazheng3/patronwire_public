/** Every plan side by side, generated from PlanLimits (lib/billing/compare.ts). Server component, plain HTML. */
import { PAID_PLANS, PLANS, PLAN_ORDER } from "@/lib/plans";
import { compareRows, type Cell } from "@/lib/billing/compare";
import { monthsFree, usd } from "@/lib/billing/change";

function CellView({ c }: { c: Cell }) {
  if (c.kind === "text") return <span className={c.text === "—" ? "text-ink-3" : "text-ink"}>{c.text}</span>;
  return c.on ? (
    <span className="inline-flex items-center text-ok">
      <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="m4.5 10.5 3.5 3.5 7.5-8" />
      </svg>
      <span className="sr-only">Included</span>
    </span>
  ) : (
    <span className="text-ink-3">
      <span aria-hidden="true">—</span>
      <span className="sr-only">Not included</span>
    </span>
  );
}

const stickyCol = "sticky left-0 z-[1] bg-[var(--pane-solid)]";
/** Row headers read as text, not as the table's small-caps column labels (.table th). */
const rowHead = `${stickyCol} text-left align-top text-sm normal-case tracking-normal`;
const SAVE = Math.max(...PAID_PLANS.map(monthsFree));

export function CompareTable() {
  const rows = compareRows();
  return (
    <div className="pane overflow-hidden">
      <div className="overflow-x-auto overscroll-x-contain">
        <table className="table min-w-[46rem]">
          <caption className="sr-only">What each PatronWire plan includes</caption>
          <thead>
            <tr>
              <th scope="col" className={`${stickyCol} w-[34%]`}>
                Plan
              </th>
              {PLAN_ORDER.map((p) => (
                <th key={p} scope="col" className="text-ink">
                  <span className="text-[0.95rem] normal-case tracking-normal">{PLANS[p].name}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row" className={rowHead}>
                <span className="font-medium text-ink">Price</span>
                <span className="block text-xs font-normal text-ink-3">US dollars.{SAVE > 0 ? ` Yearly billing is ${SAVE} months free.` : ""}</span>
              </th>
              {PLAN_ORDER.map((p) => (
                <td key={p} className="align-top">
                  {PLANS[p].monthly === 0 ? (
                    <span className="num text-ink">$0</span>
                  ) : (
                    <>
                      <span className="num text-ink">{usd(PLANS[p].monthly)}</span>
                      <span className="text-ink-3">/mo</span>
                      <span className="block text-xs text-ink-3">
                        or <span className="num">{usd(PLANS[p].yearly)}</span>/yr
                      </span>
                    </>
                  )}
                </td>
              ))}
            </tr>
            {rows.map((r) => (
              <tr key={r.key}>
                <th scope="row" className={rowHead}>
                  <span className="font-medium text-ink">{r.label}</span>
                  <span className="block text-xs font-normal leading-relaxed text-ink-3">{r.help}</span>
                </th>
                {PLAN_ORDER.map((p) => (
                  <td key={p} className="align-top text-sm">
                    <CellView c={r.cells[p]} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
