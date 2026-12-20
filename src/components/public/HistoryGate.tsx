"use client";
/**
 * The rest of a brand's sponsorship history (the page's HTML carries the first 10 rows).
 * Visitors: a sign-in prompt. Free: one click uses one of 10 monthly brand profiles (repeat views of the same
 * brand that month are free — the server counts). Paid: loads by itself. Rows come from
 * /api/brand/[slug]/history; rows already on the page are skipped.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { PendingLink } from "@/components/ui/PendingLink";
import { PLANS } from "@/lib/plans";
import { PUBLIC_DELAY_DAYS, type SponsorshipRow } from "@/lib/readmodel/types";
import { useBrandAccess } from "./BrandAccess";
import { SponsorshipRows, SponsorshipSkeleton } from "./SponsorshipRows";
import { Icon } from "./Icon";

type Load =
  | { s: "idle" }
  | { s: "loading"; rows: SponsorshipRow[] }
  | { s: "done"; rows: SponsorshipRow[]; more: boolean; offset: number; remaining: number | null }
  | { s: "limit"; used: number; limit: number }
  | { s: "error"; rows: SponsorshipRow[] };

export function HistoryGate({ slug, brandName, shownIds, moreLabel, signInHref }: { slug: string; brandName: string; shownIds: number[]; moreLabel: string; signInHref: string }) {
  const access = useBrandAccess();
  const [load, setLoad] = useState<Load>({ s: "idle" });
  const started = useRef(false);
  const shown = useRef(new Set(shownIds));

  const fetchPage = useCallback(
    async (offset: number, prev: SponsorshipRow[]) => {
      setLoad({ s: "loading", rows: prev });
      try {
        const r = await fetch(`/api/brand/${encodeURIComponent(slug)}/history?offset=${offset}`, { cache: "no-store" });
        if (r.status === 402) {
          const j = (await r.json().catch(() => ({}))) as { used?: number; limit?: number };
          setLoad({ s: "limit", used: j.used ?? PLANS.free.limits.profileViewsPerMonth, limit: j.limit ?? PLANS.free.limits.profileViewsPerMonth });
          return;
        }
        if (!r.ok) throw new Error(String(r.status));
        const j = (await r.json()) as { rows: SponsorshipRow[]; remainingViews: number | null; more?: boolean };
        const fresh = j.rows.filter((x) => !shown.current.has(x.id));
        fresh.forEach((x) => shown.current.add(x.id));
        setLoad({ s: "done", rows: [...prev, ...fresh], more: Boolean(j.more), offset: offset + j.rows.length, remaining: j.remainingViews });
      } catch {
        setLoad({ s: "error", rows: prev });
      }
    },
    [slug],
  );

  // Paid plans: no quota, load straight away.
  useEffect(() => {
    if (access.state !== "paid" || started.current) return;
    started.current = true;
    void fetchPage(0, []);
  }, [access.state, fetchPage]);

  const rows = load.s === "idle" || load.s === "limit" ? [] : load.rows;

  return (
    <div className="border-t border-line">
      {rows.length > 0 && <SponsorshipRows rows={rows} show="creator" startIndex={shownIds.length} />}
      {load.s === "loading" && <SponsorshipSkeleton count={rows.length ? 1 : 3} />}

      {load.s === "done" && (
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 text-sm text-ink-3">
          <span>
            {load.remaining != null && (
              <>
                <span className="num text-ink">{load.remaining}</span> free brand profile{load.remaining === 1 ? "" : "s"} left this month.
              </>
            )}
            {rows.length === 0 && " No older sponsorships in your plan's history window."}
          </span>
          {load.more && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => void fetchPage(load.offset, load.rows)}>
              Load more
            </button>
          )}
        </div>
      )}

      {load.s === "error" && (
        <div className="flex items-center justify-between gap-3 px-5 py-4 text-sm">
          <span className="text-bad">Couldn&apos;t load the history.</span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void fetchPage(0, [])}>Try again</button>
        </div>
      )}

      {load.s === "limit" && (
        <GateCard
          title={`You've opened ${load.used} of ${load.limit} free brand profiles this month`}
          body={`${PLANS.scout.name} and above show every brand's full history, with no monthly limit and no ${PUBLIC_DELAY_DAYS}-day delay.`}
          action={<PendingLink href="/pricing" className="btn btn-ink btn-sm">Compare plans</PendingLink>}
        />
      )}

      {load.s === "idle" && access.state === "anon" && (
        <GateCard
          title={`See ${moreLabel} by ${brandName}`}
          body={`A free account opens ${PLANS.free.limits.profileViewsPerMonth} full brand profiles a month — every sponsored creator, date, snippet and source.`}
          action={<a href={signInHref} className="btn btn-ink btn-sm">Sign up free</a>}
        />
      )}
      {load.s === "idle" && access.state === "free" && (
        <GateCard
          title={`See ${moreLabel} by ${brandName}`}
          body={`Uses one of your ${PLANS.free.limits.profileViewsPerMonth} free brand profiles this month. Opening ${brandName} again this month is free.`}
          action={
            <button type="button" className="btn btn-ink btn-sm" onClick={() => void fetchPage(0, [])}>
              Show full history
            </button>
          }
        />
      )}
      {load.s === "idle" && (access.state === "loading" || access.state === "paid") && <SponsorshipSkeleton count={2} />}
      {load.s === "idle" && access.state === "error" && (
        <GateCard title={`See ${moreLabel} by ${brandName}`} body="We couldn't check your plan just now." action={<button type="button" className="btn btn-ghost btn-sm" onClick={() => void fetchPage(0, [])}>Try again</button>} />
      )}
    </div>
  );
}

function GateCard({ title, body, action }: { title: string; body: string; action: React.ReactNode }) {
  return (
    <div className="gate">
      <div className="gate-blur" aria-hidden="true">
        <SponsorshipSkeleton count={2} />
      </div>
      <div className="gate-cta p-3">
        <div className="card flex max-w-md flex-col items-center gap-3 p-5 text-center">
          <span className="grid h-9 w-9 place-items-center rounded-full bg-fill-2 text-ink-2">
            <Icon name="lock" size={16} />
          </span>
          <p className="font-semibold leading-snug text-ink">{title}</p>
          <p className="text-sm leading-relaxed text-ink-2">{body}</p>
          {action}
        </div>
      </div>
    </div>
  );
}
