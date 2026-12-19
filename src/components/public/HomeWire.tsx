/**
 * The hero's "wire": the latest public sponsorships arriving one after another on a thin rule with a travelling
 * signal. Real rows from the home snapshot (already past the 7-day public delay); before the first publish it says
 * so plainly — the empty rails are drawn, never filled with invented names.
 */
import { PendingLink } from "@/components/ui/PendingLink";
import type { SponsorshipRow } from "@/lib/readmodel/types";
import { PUBLIC_DELAY_DAYS } from "@/lib/readmodel/types";
import { fmtDay, platformLabel } from "@/lib/public/format";
import { PlatformIcon, Icon } from "./Icon";

export function HomeWire({ rows }: { rows: SponsorshipRow[] }) {
  const shown = rows.slice(0, 6);
  return (
    <div className="pane-2 relative overflow-hidden rounded-[var(--r-lg)] shadow-[var(--shadow-soft)]">
      <div className="flex items-center justify-between gap-3 px-4 pb-3 pt-4 sm:px-5">
        <p className="flex items-center gap-2 text-[.72rem] font-semibold uppercase tracking-[.16em] text-ink-2">
          <span className={shown.length ? "dot dot-live" : "dot"} aria-hidden="true" />
          On the wire
        </p>
        <PendingLink href="/feed" className="text-xs text-ink-3 hover:text-ink">
          Public feed · {PUBLIC_DELAY_DAYS}-day delay
        </PendingLink>
      </div>
      <div className="wire" aria-hidden="true" />
      {shown.length > 0 ? (
        <ol className="divide-y divide-[var(--line)]">
          {shown.map((r, i) => (
            <li key={r.id} className="fade-in" style={{ animationDelay: `${120 + i * 110}ms` }}>
              <PendingLink href={`/brands/${r.brand.slug}`} className="group grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 px-4 py-3 transition-colors hover:bg-fill-1 sm:px-5">
                <span className="grid h-8 w-8 place-items-center rounded-full bg-fill-2 text-ink-2" title={platformLabel(r.creator.platform)}>
                  <PlatformIcon platform={r.creator.platform} size={14} />
                </span>
                <span className="min-w-0">
                  <span className="block truncate text-[.95rem] font-semibold text-ink">{r.brand.name}</span>
                  <span className="flex min-w-0 items-center gap-1 text-[.82rem] text-ink-3">
                    <Icon name="right" size={12} className="shrink-0" />
                    <span className="truncate">{r.creator.title}</span>
                  </span>
                </span>
                <time dateTime={r.observedAt} className="num text-xs text-ink-3">{fmtDay(r.observedAt)}</time>
              </PendingLink>
            </li>
          ))}
        </ol>
      ) : (
        <div className="px-4 py-5 sm:px-5">
          <ul className="space-y-3" aria-hidden="true">
            {[0.9, 0.7, 0.8, 0.6].map((w, i) => (
              <li key={i} className="flex items-center gap-3">
                <span className="h-8 w-8 rounded-full bg-fill-2" />
                <span className="h-3 rounded-full bg-fill-2" style={{ width: `${w * 70}%` }} />
              </li>
            ))}
          </ul>
          <p className="mt-5 text-sm leading-relaxed text-ink-2">
            The wire goes live with the first hourly data run. Real sponsorships will appear here — we never fill it with examples.
          </p>
        </div>
      )}
    </div>
  );
}
