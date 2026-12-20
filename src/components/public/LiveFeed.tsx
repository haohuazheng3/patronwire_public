"use client";
/**
 * The top of /feed for signed-in paid members: sponsorships inside the public delay window from /api/live/feed,
 * merged above the delayed public list with a "Live" badge. Visitors and Free members see the count gate.
 * Visitors never trigger a request.
 */
import { useEffect, useState } from "react";
import { useAuth } from "@clerk/nextjs";
import { PendingLink } from "@/components/ui/PendingLink";
import { PLANS } from "@/lib/plans";
import type { SponsorshipRow } from "@/lib/readmodel/types";
import { PUBLIC_DELAY_DAYS } from "@/lib/readmodel/types";
import { SponsorshipRows, SponsorshipSkeleton } from "./SponsorshipRows";
import { Icon } from "./Icon";

type State = { s: "loading" } | { s: "free" } | { s: "paid"; items: SponsorshipRow[]; cursor: string | null; more: boolean } | { s: "error" };

export function LiveFeed({ freshCount, publicBefore, knownIds, signInHref }: { freshCount: number; publicBefore: string; knownIds: number[]; signInHref: string }) {
  const { isLoaded, isSignedIn } = useAuth();
  const [state, setState] = useState<State>({ s: "loading" });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!isLoaded || !isSignedIn) return;
    let alive = true;
    load(null).then((st) => {
      if (alive) setState(st);
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLoaded, isSignedIn]);

  async function load(cursor: string | null, prev: SponsorshipRow[] = []): Promise<State> {
    try {
      const r = await fetch(`/api/live/feed${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`, { cache: "no-store" });
      if (r.status === 402 || r.status === 401) return { s: "free" };
      if (!r.ok) throw new Error(String(r.status));
      const j = (await r.json()) as { items: SponsorshipRow[]; nextCursor?: string | null };
      const known = new Set([...knownIds, ...prev.map((x) => x.id)]);
      const cut = Date.parse(publicBefore) || 0;
      const fresh = j.items.filter((x) => Date.parse(x.observedAt) >= cut && !known.has(x.id));
      const reachedPublic = j.items.some((x) => Date.parse(x.observedAt) < cut);
      return { s: "paid", items: [...prev, ...fresh], cursor: j.nextCursor ?? null, more: Boolean(j.nextCursor) && !reachedPublic };
    } catch {
      return { s: "error" };
    }
  }

  async function more() {
    if (state.s !== "paid" || !state.cursor) return;
    setBusy(true);
    const next = await load(state.cursor, state.items);
    setState(next);
    setBusy(false);
  }

  const current: State | { s: "anon" } = !isLoaded ? { s: "loading" } : !isSignedIn ? { s: "anon" } : state;

  if (current.s === "paid") {
    if (current.items.length === 0) {
      return <p className="px-5 py-4 text-sm text-ink-3">Nothing newer than the public feed right now — new sponsorships appear here the hour we detect them.</p>;
    }
    return (
      <div className="border-b border-line">
        <p className="flex items-center gap-2 px-5 pt-4 text-xs font-semibold uppercase tracking-[.14em] text-accent-text">
          <span className="dot dot-live" aria-hidden="true" /> Live · last {PUBLIC_DELAY_DAYS} days
        </p>
        <SponsorshipRows rows={current.items} show="both" live />
        {current.more && (
          <div className="px-5 pb-4">
            <button type="button" className="btn btn-ghost btn-sm" data-pending={busy ? "true" : undefined} disabled={busy} onClick={() => void more()}>
              Load more live
            </button>
          </div>
        )}
      </div>
    );
  }
  if (current.s === "loading") return <SponsorshipSkeleton count={2} />;
  if (current.s === "error") return <p className="px-5 py-4 text-sm text-bad">Couldn&apos;t load the live feed. Refresh to try again.</p>;
  if (freshCount <= 0) return null;
  return (
    <div className="m-3 flex flex-col gap-3 rounded-[var(--r-md)] bg-fill-1 p-4 ring-1 ring-line sm:flex-row sm:items-center sm:justify-between sm:p-5">
      <div className="flex items-start gap-3">
        <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-full bg-accent-soft text-accent-text">
          <Icon name="lock" size={15} />
        </span>
        <p className="text-[.95rem] leading-relaxed text-ink-2">
          {/* freshCount counts rows whose content was published inside the delay (observedAt), not detection time. */}
          <span className="num font-semibold text-ink">{freshCount.toLocaleString("en-US")}</span> sponsorship{freshCount === 1 ? "" : "s"} in content published in the last {PUBLIC_DELAY_DAYS} days.{" "}
          The public feed shows each one {PUBLIC_DELAY_DAYS} days after publication; <span className="text-ink">Scout shows them the hour we find them.</span>
        </p>
      </div>
      {current.s === "anon" ? (
        <a href={signInHref} className="btn btn-ink btn-sm shrink-0">Start free</a>
      ) : (
        <PendingLink href="/pricing" className="btn btn-ink btn-sm shrink-0">See {PLANS.scout.name} — ${PLANS.scout.monthly}/mo</PendingLink>
      )}
    </div>
  );
}
