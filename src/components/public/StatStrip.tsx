import { fmtInt } from "@/lib/public/format";

/** A row of counters; zero or missing values are dropped (we never show "0 brands" as if it were a fact). */
export function StatStrip({ items, className = "" }: { items: { label: string; value: number | null | undefined; hint?: string }[]; className?: string }) {
  const shown = items.filter((i) => typeof i.value === "number" && i.value > 0);
  if (shown.length === 0) return null;
  const cols = ["sm:grid-cols-1", "sm:grid-cols-2", "sm:grid-cols-3", "sm:grid-cols-4"][Math.min(4, shown.length) - 1];
  return (
    <dl className={`grid ${shown.length === 1 ? "grid-cols-1" : "grid-cols-2"} gap-px overflow-hidden rounded-[var(--r-md)] bg-[var(--line)] ${cols} ${className}`}>
      {shown.map((i) => (
        <div key={i.label} className="bg-[var(--pane-solid)] px-4 py-3.5" title={i.hint}>
          <dt className="text-[.7rem] font-semibold uppercase tracking-[.12em] text-ink-3">{i.label}</dt>
          <dd className="num mt-1 text-2xl text-ink">{fmtInt(i.value)}</dd>
        </div>
      ))}
    </dl>
  );
}
