/**
 * Inline SVG charts (server-rendered, no JS): monthly bars for brand activity, daily bars for /stats and
 * horizontal bar lists for breakdowns. Every chart carries a screen-reader table with the same numbers.
 * Ink tones only; the accent stays reserved for actions and live markers.
 */
import type { MonthCount } from "@/lib/readmodel/types";
import { fmtDay, fmtInt, fmtMonth } from "@/lib/public/format";

export function MonthBars({ data, label }: { data: MonthCount[]; label: string }) {
  const W = 600;
  const H = 168;
  const top = 18;
  const bottom = 26;
  const n = Math.max(1, data.length);
  const max = Math.max(1, ...data.map((d) => d.count));
  const slot = W / n;
  const bw = Math.min(30, slot * 0.56);
  const total = data.reduce((s, d) => s + d.count, 0);
  return (
    <figure>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={`${label}: ${fmtInt(total)} in ${n} months`}>
        {[0.5, 1].map((f) => (
          <line key={f} x1={0} x2={W} y1={top + (H - top - bottom) * (1 - f)} y2={top + (H - top - bottom) * (1 - f)} stroke="var(--chart-grid)" strokeDasharray="3 5" />
        ))}
        <line x1={0} x2={W} y1={H - bottom} y2={H - bottom} stroke="var(--line-2)" />
        {data.map((d, i) => {
          const h = d.count === 0 ? 0 : Math.max(3, ((H - top - bottom) * d.count) / max);
          const x = i * slot + (slot - bw) / 2;
          const y = H - bottom - h;
          const last = i === data.length - 1;
          return (
            <g key={d.month}>
              <title>{`${fmtMonth(d.month, true)}: ${fmtInt(d.count)}`}</title>
              {h > 0 && <rect x={x} y={y} width={bw} height={h} rx={Math.min(8, bw / 2.5)} fill="var(--ink)" opacity={last ? 0.85 : 0.22 + 0.5 * (d.count / max)} />}
              {d.count > 0 && (
                <text x={x + bw / 2} y={y - 5} textAnchor="middle" fontSize="11" fill="var(--chart-ink)" style={{ fontFamily: "var(--font-mono)" }}>
                  {d.count}
                </text>
              )}
              <text x={x + bw / 2} y={H - 8} textAnchor="middle" fontSize="11" fill="var(--chart-ink)">
                {fmtMonth(d.month)}
              </text>
            </g>
          );
        })}
      </svg>
      <table className="sr-only">
        <caption>{label}</caption>
        <thead><tr><th>Month</th><th>Count</th></tr></thead>
        <tbody>{data.map((d) => <tr key={d.month}><td>{fmtMonth(d.month, true)}</td><td>{d.count}</td></tr>)}</tbody>
      </table>
    </figure>
  );
}

export function DayBars({ data, label }: { data: { day: string; value: number }[]; label: string }) {
  const W = 720;
  const H = 150;
  const bottom = 22;
  const n = Math.max(1, data.length);
  const max = Math.max(1, ...data.map((d) => d.value));
  const slot = W / n;
  const bw = Math.max(2, slot * 0.62);
  return (
    <figure>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={label}>
        <line x1={0} x2={W} y1={H - bottom} y2={H - bottom} stroke="var(--line-2)" />
        {data.map((d, i) => {
          const h = d.value === 0 ? 0 : Math.max(2, ((H - bottom - 8) * d.value) / max);
          return (
            <g key={d.day}>
              <title>{`${fmtDay(d.day)}: ${fmtInt(d.value)}`}</title>
              {h > 0 && <rect x={i * slot + (slot - bw) / 2} y={H - bottom - h} width={bw} height={h} rx={Math.min(3, bw / 2)} fill="var(--ink)" opacity={i === data.length - 1 ? 0.85 : 0.35} />}
            </g>
          );
        })}
        {data.length > 0 && (
          <>
            <text x={0} y={H - 5} fontSize="11" fill="var(--chart-ink)">{fmtDay(data[0].day)}</text>
            <text x={W} y={H - 5} fontSize="11" fill="var(--chart-ink)" textAnchor="end">{fmtDay(data[data.length - 1].day)}</text>
          </>
        )}
      </svg>
      <table className="sr-only">
        <caption>{label}</caption>
        <thead><tr><th>Day</th><th>Count</th></tr></thead>
        <tbody>{data.map((d) => <tr key={d.day}><td>{d.day}</td><td>{d.value}</td></tr>)}</tbody>
      </table>
    </figure>
  );
}

/** Horizontal bars: label, bar, count. Rows with zero are dropped; nothing renders when all are zero. */
export function BarList({ items, total }: { items: { key: string; label: string; value: number }[]; total?: number }) {
  const rows = items.filter((r) => r.value > 0).sort((a, b) => b.value - a.value);
  if (rows.length === 0) return <p className="text-sm text-ink-3">No data yet.</p>;
  const max = Math.max(...rows.map((r) => r.value));
  const sum = total ?? rows.reduce((s, r) => s + r.value, 0);
  return (
    <ul className="space-y-2.5">
      {rows.map((r) => (
        <li key={r.key} className="grid grid-cols-[minmax(0,7.5rem)_1fr_auto] items-center gap-3 text-sm">
          <span className="truncate text-ink-2">{r.label}</span>
          <span className="h-2 overflow-hidden rounded-full bg-fill-2" aria-hidden="true">
            <span className="block h-full rounded-full bg-[var(--ink)] opacity-70" style={{ width: `${Math.max(4, (r.value / max) * 100)}%` }} />
          </span>
          <span className="num w-16 text-right text-ink">
            {fmtInt(r.value)}
            {sum > 0 && <span className="ml-1 text-[.7rem] text-ink-3">{Math.round((r.value / sum) * 100)}%</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}
