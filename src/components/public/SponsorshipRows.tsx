/**
 * Sponsorship evidence rows: date, who, platform, kind, the ≤280-char snippet with its source link, promo code.
 * Presentational only (no hooks), so server pages and client gates render identical rows.
 * `show` picks the counterpart: on a brand page the creator, on a creator page the brand, in feeds both.
 */
import { PendingLink } from "@/components/ui/PendingLink";
import type { SponsorshipRow } from "@/lib/readmodel/types";
import { bandName, fmtDate, platformLabel, safeHref, truncate } from "@/lib/public/format";
import { rowLabels } from "@/lib/public/disclosure";
import { Icon, PlatformIcon } from "./Icon";
import { Tag } from "./Chips";

export function SponsorshipRows({
  rows,
  show = "creator",
  live = false,
  startIndex = 0,
}: {
  rows: SponsorshipRow[];
  show?: "creator" | "brand" | "both";
  live?: boolean;
  startIndex?: number;
}) {
  if (rows.length === 0) return null;
  return (
    <ol className="divide-y divide-[var(--line)]" start={startIndex + 1}>
      {rows.map((r) => (
        <SponsorshipItem key={r.id} row={r} show={show} live={live} />
      ))}
    </ol>
  );
}

export function SponsorshipItem({ row: r, show, live }: { row: SponsorshipRow; show: "creator" | "brand" | "both"; live?: boolean }) {
  const source = safeHref(r.evidenceUrl) ?? safeHref(r.contentUrl);
  // "Inferred" follows the evidence (lib/public/disclosure.ts): no written disclosure, or a low score.
  const labels = rowLabels(r);
  return (
    <li className="grid gap-x-5 gap-y-2 px-4 py-4 sm:px-5 md:grid-cols-[6.5rem_minmax(0,1fr)]">
      <div className="flex items-center gap-2 md:block">
        <time dateTime={r.observedAt} className="num text-sm text-ink-2">{fmtDate(r.observedAt)}</time>
        {live && (
          <span className="chip chip-accent chip-static !px-2 !py-0.5 !text-[.68rem] md:mt-1.5">
            <span className="dot dot-live !h-1.5 !w-1.5" aria-hidden="true" />
            Live
          </span>
        )}
      </div>
      <div className="min-w-0">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 leading-snug">
          {(show === "brand" || show === "both") && (
            <PendingLink href={`/brands/${r.brand.slug}`} className="font-semibold text-ink hover:underline hover:decoration-line-2 hover:underline-offset-4">
              {r.brand.name}
            </PendingLink>
          )}
          {show === "both" && <Icon name="right" size={13} className="text-ink-3" />}
          {(show === "creator" || show === "both") && (
            <PendingLink href={`/creators/${r.creator.slug}`} className={`${show === "both" ? "font-medium text-ink-2" : "font-semibold text-ink"} hover:underline hover:decoration-line-2 hover:underline-offset-4`}>
              {r.creator.title}
            </PendingLink>
          )}
        </p>
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          <Tag>
            <PlatformIcon platform={r.creator.platform} size={11} />
            {platformLabel(r.creator.platform)}
          </Tag>
          <Tag>{labels.kind}</Tag>
          {(show === "creator" || show === "both") && r.creator.audienceBand !== "unknown" && <Tag>{bandName(r.creator.audienceBand)}</Tag>}
          {r.promoCode && (
            <Tag title="Promo code from the disclosure">
              <Icon name="tag" size={11} />
              <span className="num">{r.promoCode}</span>
            </Tag>
          )}
          {labels.inferred && <Tag title={labels.inferred}>Inferred</Tag>}
        </div>
        {r.contentTitle && <p className="mt-2 truncate text-sm text-ink-3">{truncate(r.contentTitle, 140)}</p>}
        {r.evidence && (
          <blockquote className="mt-2 border-l-2 border-line-2 pl-3 text-[.92rem] leading-relaxed text-ink-2 wrap-anywhere">
            “{truncate(r.evidence, 280)}”
          </blockquote>
        )}
        {source && (
          <a href={source} target="_blank" rel="noopener nofollow ugc" className="mt-2 inline-flex items-center gap-1 text-sm font-medium text-accent-text hover:underline hover:underline-offset-4">
            Source <Icon name="arrow" size={13} />
          </a>
        )}
      </div>
    </li>
  );
}

/** Skeleton rows shaped like SponsorshipItem (loading gated rows). */
export function SponsorshipSkeleton({ count = 3 }: { count?: number }) {
  return (
    <ul className="divide-y divide-[var(--line)]" aria-hidden="true">
      {Array.from({ length: count }, (_, i) => (
        <li key={i} className="grid gap-x-5 gap-y-2 px-4 py-4 sm:px-5 md:grid-cols-[6.5rem_1fr]">
          <div className="skeleton h-4 w-20" />
          <div className="space-y-2">
            <div className="skeleton h-4 w-1/2" />
            <div className="skeleton h-3.5 w-1/3" />
            <div className="skeleton h-12 w-full" />
          </div>
        </li>
      ))}
    </ul>
  );
}
