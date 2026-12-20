"use client";
/**
 * The program's term change history (Pro). Loaded on click, never on page view, so a visit does not wake the
 * database: visitors get a sign-in link, Free/Scout get an honest upgrade note, Pro sees every recorded change.
 */
import { useState } from "react";
import { useAuth } from "@clerk/nextjs";
import { PendingLink } from "@/components/ui/PendingLink";
import { PLANS } from "@/lib/plans";
import { fmtDate } from "@/lib/public/format";
import { termLabel, termValue, type TermChange } from "@/lib/public/programTerms";
import { Icon } from "./Icon";

type State =
  | { s: "idle" }
  | { s: "loading" }
  | { s: "ok"; changes: TermChange[] }
  | { s: "locked" }
  | { s: "error"; msg: string };

export function ProgramChanges({ slug, lastChangedAt, signInHref }: { slug: string; lastChangedAt: string | null; signInHref: string }) {
  const { isLoaded, isSignedIn } = useAuth();
  const [st, setSt] = useState<State>({ s: "idle" });

  async function load() {
    setSt({ s: "loading" });
    try {
      const r = await fetch(`/api/live/program/${encodeURIComponent(slug)}`, { cache: "no-store" });
      if (r.status === 402) return setSt({ s: "locked" });
      if (r.status === 401) return setSt({ s: "error", msg: "Your session ended. Sign in again to load the history." });
      if (!r.ok) return setSt({ s: "error", msg: "Couldn't load the history. Try again in a moment." });
      const j = (await r.json()) as { changes?: TermChange[] };
      setSt({ s: "ok", changes: Array.isArray(j.changes) ? j.changes : [] });
    } catch {
      setSt({ s: "error", msg: "Network error. Check your connection and try again." });
    }
  }

  const intro = lastChangedAt ? (
    <>Terms last changed <time dateTime={lastChangedAt}>{fmtDate(lastChangedAt)}</time>.</>
  ) : (
    <>No change to these terms recorded since we started tracking this program.</>
  );

  return (
    <div>
      <p className="text-sm leading-relaxed text-ink-2">{intro} Pro shows every recorded change, with the value before and after.</p>
      <div className="mt-4">
        {!isLoaded ? (
          <div className="skeleton h-10 w-48 rounded-full" />
        ) : !isSignedIn ? (
          <a href={signInHref} className="btn btn-ghost btn-sm">
            <Icon name="lock" size={14} /> Sign in to see the history
          </a>
        ) : st.s === "idle" || st.s === "loading" ? (
          <button type="button" className="btn btn-ghost btn-sm" onClick={load} data-pending={st.s === "loading" ? "true" : undefined} disabled={st.s === "loading"}>
            <Icon name="clock" size={14} /> Show change history
          </button>
        ) : st.s === "locked" ? (
          <div className="rounded-[var(--r-md)] bg-fill-1 p-4 ring-1 ring-line">
            <p className="text-sm text-ink-2">Change history is part of {PLANS.pro.name} (${PLANS.pro.monthly}/month), together with alerts when a program changes its pay.</p>
            <PendingLink href="/pricing" className="btn btn-ink btn-sm mt-3">See Pro</PendingLink>
          </div>
        ) : st.s === "error" ? (
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-sm text-bad" role="alert">{st.msg}</p>
            <button type="button" className="btn btn-quiet btn-sm" onClick={load}>Retry</button>
          </div>
        ) : st.changes.length === 0 ? (
          <p className="text-sm text-ink-3">No recorded changes yet.</p>
        ) : (
          <ol className="fade-in space-y-3">
            {st.changes.map((c, i) => (
              <li key={`${c.changedAt}-${i}`} className="rounded-[var(--r-md)] bg-fill-1 p-4 ring-1 ring-line">
                <p className="num text-xs text-ink-3">{fmtDate(c.changedAt)}</p>
                <dl className="mt-2 space-y-1.5">
                  {c.fields.map((f) => (
                    <div key={f} className="grid gap-1 text-sm sm:grid-cols-[10rem_minmax(0,1fr)]">
                      <dt className="text-ink-3">{termLabel(f)}</dt>
                      <dd className="min-w-0 break-words text-ink-2">
                        <span className="line-through decoration-line-2">{termValue(f, c.before[f])}</span>
                        <span className="mx-1.5 text-ink-3">→</span>
                        <span className="text-ink">{termValue(f, c.after[f])}</span>
                      </dd>
                    </div>
                  ))}
                </dl>
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  );
}
