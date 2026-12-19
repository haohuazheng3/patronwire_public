import { PendingLink } from "@/components/ui/PendingLink";
import type { ProgramCard as ProgramCardT } from "@/lib/readmodel/types";
import { fmtDate, payHeadline, payModelName, paysCash, programKindName, platformLabel } from "@/lib/public/format";
import { StatusChip, Tag } from "./Chips";

/** A program card: the pay model comes first (cash vs credits at a glance), then who, what, status, checked date. */
export function ProgramCard({ program: p, showBrand = true }: { program: ProgramCardT; showBrand?: boolean }) {
  const cash = paysCash(p);
  return (
    <PendingLink href={`/programs/${p.slug}`} className="card lift group flex h-full flex-col gap-3 p-4 sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className={`text-[.7rem] font-semibold uppercase tracking-[.12em] ${cash ? "text-ok" : "text-ink-3"}`}>{payModelName(p.payModel)}</p>
          <p className="num mt-1 text-lg leading-snug text-ink">{payHeadline(p)}</p>
        </div>
        <StatusChip status={p.status} />
      </div>
      <div className="min-w-0">
        <p className="font-semibold leading-snug text-ink group-hover:underline group-hover:decoration-line-2 group-hover:underline-offset-4">{p.title}</p>
        {showBrand && <p className="truncate text-sm text-ink-3">{p.brand.name} · {programKindName(p.kind)}</p>}
        {!showBrand && <p className="truncate text-sm text-ink-3">{programKindName(p.kind)}</p>}
      </div>
      {p.summary && <p className="line-clamp-2 text-sm leading-relaxed text-ink-2">{p.summary}</p>}
      <div className="mt-auto flex flex-wrap items-center gap-1.5 pt-1">
        {p.platforms.slice(0, 3).map((pl) => (
          <Tag key={pl}>{platformLabel(pl)}</Tag>
        ))}
        {p.minAudience != null && <Tag>Min {p.minAudience.toLocaleString("en-US")} audience</Tag>}
        {p.reviewState === "verified" && <Tag title="Terms checked by a person">Verified</Tag>}
        <span className="ml-auto text-xs text-ink-3">{p.lastCheckedAt ? `Checked ${fmtDate(p.lastCheckedAt)}` : `Found ${fmtDate(p.firstSeenAt)}`}</span>
      </div>
    </PendingLink>
  );
}
