/**
 * Building blocks of the ops console: floating panes on the empty field, dense tables inside them. Server-safe (no
 * hooks); interactive pieces live in their own client files.
 */
import type { ReactNode } from "react";
import { PendingLink } from "@/components/ui/PendingLink";

export type Tone = "ok" | "warn" | "bad" | "idle";

export function Section({ title, aside, children, id, tone, className = "" }: { title: string; aside?: ReactNode; children: ReactNode; id?: string; tone?: "warn" | "bad"; className?: string }) {
  return (
    <section id={id} className={`pane min-w-0 p-4 sm:p-5 ${className}`} style={tone ? { borderColor: tone === "bad" ? "var(--bad)" : "var(--warn)" } : undefined}>
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h2 className="text-[15px] font-semibold tracking-tight">{title}</h2>
        {aside && <div className="text-xs text-ink-3">{aside}</div>}
      </div>
      {children}
    </section>
  );
}

export function Stat({ label, value, sub, tone, href }: { label: string; value: ReactNode; sub?: ReactNode; tone?: Tone; href?: string }) {
  const color = tone === "bad" ? "text-bad" : tone === "warn" ? "text-warn" : tone === "ok" ? "text-ok" : "";
  const body = (
    <>
      <div className="eyebrow !text-[10px]">{label}</div>
      <div className={`num mt-1.5 text-2xl font-semibold leading-none ${color}`}>{value}</div>
      {sub && <div className="mt-1.5 text-xs leading-snug text-ink-3">{sub}</div>}
    </>
  );
  const cls = "pane-2 block min-w-0 px-4 py-3";
  return href ? (
    <PendingLink href={href} className={`${cls} lift`}>
      {body}
    </PendingLink>
  ) : (
    <div className={cls}>{body}</div>
  );
}

const PILL: Record<Tone, string> = {
  ok: "bg-ok/12 text-ok",
  warn: "bg-warn/14 text-warn",
  bad: "bg-bad/12 text-bad",
  idle: "bg-fill-2 text-ink-3",
};
const ICON: Record<Tone, string> = { ok: "✓", warn: "!", bad: "✕", idle: "–" };

export function Pill({ tone, children, title }: { tone: Tone; children: ReactNode; title?: string }) {
  return (
    <span title={title} className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold ${PILL[tone]}`}>
      <span aria-hidden>{ICON[tone]}</span>
      {children}
    </span>
  );
}

/** Status dot; `live` (the one vermilion mark) for a healthy thing that is running right now. */
export function Dot({ tone, live }: { tone: Tone; live?: boolean }) {
  const cls = live && tone === "ok" ? "dot-live" : tone === "ok" ? "dot-ok" : tone === "warn" ? "dot-warn" : tone === "bad" ? "dot-bad" : "";
  return <span className={`dot ${cls}`} aria-hidden />;
}

export type Cell = ReactNode;

/** Dense table in a scroll container (works at 390 px: the table scrolls, the page does not). */
export function Table({ head, rows, empty = "Nothing here.", align }: { head: string[]; rows: Cell[][]; empty?: string; align?: ("left" | "right")[] }) {
  return (
    <div className="min-w-0 overflow-x-auto rounded-[var(--r-md)] border border-line">
      <table className="w-full border-separate border-spacing-0 text-left text-[13px]">
        <thead>
          <tr>
            {head.map((h, i) => (
              <th key={`${h}-${i}`} className={`whitespace-nowrap border-b border-line bg-fill-1 px-3 py-2 text-[10.5px] font-semibold uppercase tracking-wider text-ink-3 ${align?.[i] === "right" ? "text-right" : ""}`}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && (
            <tr>
              <td className="px-3 py-8 text-center text-ink-3" colSpan={head.length}>
                {empty}
              </td>
            </tr>
          )}
          {rows.map((r, i) => (
            <tr key={i} className="align-top transition-colors hover:bg-fill-1">
              {r.map((c, j) => (
                <td key={j} className={`border-b border-line px-3 py-2 text-ink-2 ${align?.[j] === "right" ? "num text-right" : ""}`}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function KV({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="divide-y divide-line text-[13px]">
      {rows.map(([k, v]) => (
        <div key={k} className="flex items-start justify-between gap-4 py-1.5">
          <dt className="shrink-0 text-ink-3">{k}</dt>
          <dd className="min-w-0 break-words text-right text-ink-2">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Filters({ children }: { children: ReactNode }) {
  return <div className="mb-3 flex flex-wrap items-center gap-1.5">{children}</div>;
}

export function FilterChip({ href, on, children }: { href: string; on?: boolean; children: ReactNode }) {
  return (
    <PendingLink href={href} className="chip !px-3 !py-1.5 !text-xs" data-on={on ? "true" : undefined} aria-current={on ? "page" : undefined}>
      {children}
    </PendingLink>
  );
}

export function Pager({ base, page, count, limit }: { base: string; page: number; count: number; limit: number }) {
  const sep = base.includes("?") ? "&" : "?";
  if (page === 0 && count < limit) return null;
  return (
    <div className="mt-3 flex items-center justify-between text-xs text-ink-3">
      <span>
        page <span className="num">{page + 1}</span> · <span className="num">{count}</span> rows
      </span>
      <span className="flex gap-2">
        {page > 0 && (
          <PendingLink className="chip !px-3 !py-1 !text-xs" href={`${base}${sep}page=${page - 1}`}>
            ← Newer
          </PendingLink>
        )}
        {count >= limit && (
          <PendingLink className="chip !px-3 !py-1 !text-xs" href={`${base}${sep}page=${page + 1}`}>
            Older →
          </PendingLink>
        )}
      </span>
    </div>
  );
}

export function Code({ children, max = 160 }: { children: string; max?: number }) {
  const s = children.length > max ? `${children.slice(0, max - 1)}…` : children;
  return <code className="break-all font-mono text-[11.5px] text-ink-3">{s}</code>;
}

/** Long text behind a disclosure: the first line shows, the rest on click. */
export function More({ text, lines = 2, mono }: { text: string | null | undefined; lines?: number; mono?: boolean }) {
  if (!text) return <span className="text-ink-3">—</span>;
  const short = text.length <= 140 && !text.includes("\n");
  if (short) return <span className={mono ? "font-mono text-[11.5px]" : ""}>{text}</span>;
  return (
    <details className="group max-w-[38rem]">
      <summary className={`cursor-pointer list-none ${mono ? "font-mono text-[11.5px]" : ""}`} style={{ display: "-webkit-box", WebkitLineClamp: lines, WebkitBoxOrient: "vertical", overflow: "hidden" }}>
        {text.slice(0, 400)}
      </summary>
      <pre className={`mt-2 max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-[var(--r-sm)] bg-fill-1 p-2 ${mono ? "font-mono text-[11.5px]" : "font-sans text-[13px]"}`}>{text}</pre>
    </details>
  );
}

export function ExtLink({ href, children }: { href: string | null | undefined; children?: ReactNode }) {
  if (!href) return <span className="text-ink-3">—</span>;
  let label: ReactNode = children;
  if (!label) {
    try {
      const u = new URL(href);
      label = `${u.hostname.replace(/^www\./, "")}${u.pathname.length > 1 ? u.pathname.slice(0, 32) : ""}`;
    } catch {
      label = href.slice(0, 40);
    }
  }
  return (
    <a href={href} target="_blank" rel="noreferrer noopener" className="break-all text-accent-text underline decoration-1 underline-offset-2">
      {label}
    </a>
  );
}

/** "Ago" text with the exact instant on hover. */
export function When({ at, text }: { at: Date | string | null | undefined; text: string }) {
  if (!at) return <span className="text-ink-3">—</span>;
  const iso = typeof at === "string" ? at : at.toISOString();
  return (
    <time dateTime={iso} title={iso.replace("T", " ").slice(0, 19) + " UTC"} className="whitespace-nowrap">
      {text}
    </time>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="rounded-[var(--r-md)] border border-dashed border-line-2 px-4 py-6 text-center text-sm text-ink-3">{children}</p>;
}

export function Meter({ value, max, tone }: { value: number; max: number; tone: Tone }) {
  const pct = max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;
  const bg = tone === "bad" ? "var(--bad)" : tone === "warn" ? "var(--warn)" : "var(--ok)";
  return (
    <div className="h-2 w-full overflow-hidden rounded-full bg-fill-2" role="meter" aria-valuemin={0} aria-valuemax={max} aria-valuenow={value}>
      <div className="h-full rounded-full" style={{ width: `${pct}%`, background: bg }} />
    </div>
  );
}
