"use client";
/**
 * Sponsorships inside the 7-day public delay. Public HTML only ever shows their count (nothing is hidden in the
 * page — no cloaking); paid members get the rows from /api/live/brand/[slug] via BrandAccess.
 */
import { PendingLink } from "@/components/ui/PendingLink";
import { PLANS } from "@/lib/plans";
import { PUBLIC_DELAY_DAYS } from "@/lib/readmodel/types";
import { useBrandAccess } from "./BrandAccess";
import { SponsorshipRows } from "./SponsorshipRows";
import { Icon } from "./Icon";

export function FreshGate({ freshCount, brandName, signInHref }: { freshCount: number; brandName: string; signInHref: string }) {
  const access = useBrandAccess();
  if (access.state === "paid") {
    if (access.fresh.length === 0) return null;
    return (
      <div className="border-b border-line">
        <p className="flex items-center gap-2 px-5 pt-4 text-xs font-semibold uppercase tracking-[.14em] text-accent-text">
          <span className="dot dot-live" aria-hidden="true" /> Last {PUBLIC_DELAY_DAYS} days · live for your plan
        </p>
        <SponsorshipRows rows={access.fresh} show="creator" live />
      </div>
    );
  }
  if (freshCount <= 0) return null;
  const n = freshCount;
  return (
    <div className="m-3 flex flex-col gap-3 rounded-[var(--r-md)] bg-fill-1 p-4 ring-1 ring-line sm:flex-row sm:items-center sm:justify-between sm:p-5">
      <div className="flex items-start gap-3">
        <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-full bg-accent-soft text-accent-text">
          <Icon name="lock" size={15} />
        </span>
        <p className="text-[.95rem] leading-relaxed text-ink-2">
          <span className="num font-semibold text-ink">{n}</span> newer sponsorship{n === 1 ? "" : "s"} by {brandName} in the last {PUBLIC_DELAY_DAYS} days.{" "}
          <span className="text-ink">Scout shows them live</span> — and alerts you the day {brandName} pays the next creator.
        </p>
      </div>
      {access.state === "anon" ? (
        <a href={signInHref} className="btn btn-ink btn-sm shrink-0">Start free</a>
      ) : access.state === "loading" ? (
        <span className="skeleton block h-9 w-32 shrink-0 rounded-full" aria-hidden="true" />
      ) : (
        <PendingLink href="/pricing" className="btn btn-ink btn-sm shrink-0">See {PLANS.scout.name} — ${PLANS.scout.monthly}/mo</PendingLink>
      )}
    </div>
  );
}
