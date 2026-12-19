import { PendingLink } from "@/components/ui/PendingLink";
import type { BrandCard as BrandCardT } from "@/lib/readmodel/types";
import { categoryName, fmtDate, fmtInt } from "@/lib/public/format";
import { BrandLogo } from "./BrandLogo";
import { MomentumChip, Tag } from "./Chips";

/** A brand in a directory grid: identity, momentum and the two numbers that matter (90-day sponsorships, creators). */
export function BrandCard({ brand, compact = false }: { brand: BrandCardT; compact?: boolean }) {
  return (
    <PendingLink href={`/brands/${brand.slug}`} className="card lift group flex h-full flex-col gap-4 p-4 sm:p-5">
      <div className="flex items-start gap-3">
        <BrandLogo name={brand.name} domain={brand.domain} logoUrl={brand.logoUrl} size={compact ? 36 : 44} />
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold leading-tight text-ink group-hover:underline group-hover:decoration-line-2 group-hover:underline-offset-4">{brand.name}</p>
          <p className="truncate text-sm text-ink-3">{brand.domain}</p>
        </div>
        <MomentumChip momentum={brand.momentum} />
      </div>
      {!compact && (
        <div className="flex flex-wrap gap-1.5">
          {brand.categories.slice(0, 2).map((c) => (
            <Tag key={c}>{categoryName(c)}</Tag>
          ))}
          {brand.smallCreatorFriendly && <Tag title="Has sponsored a creator with a known audience under 10k (from a public size signal) in the last 180 days">Pays small creators</Tag>}
          {brand.hasOpenProgram && <Tag title="Runs an open creator, affiliate or ambassador program">Open program</Tag>}
        </div>
      )}
      <dl className="mt-auto grid grid-cols-3 gap-2 border-t border-line pt-3 text-sm">
        <div>
          <dt className="text-[.7rem] uppercase tracking-wider text-ink-3">90 days</dt>
          <dd className="num text-base text-ink">{fmtInt(brand.sponsorships90d)}</dd>
        </div>
        <div>
          <dt className="text-[.7rem] uppercase tracking-wider text-ink-3">Creators</dt>
          <dd className="num text-base text-ink">{fmtInt(brand.creators90d)}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-[.7rem] uppercase tracking-wider text-ink-3">Last seen</dt>
          <dd className="num truncate text-[.82rem] leading-6 text-ink-2">{brand.lastSeenAt ? fmtDate(brand.lastSeenAt).replace(/, \d{4}$/, "") : "—"}</dd>
        </div>
      </dl>
    </PendingLink>
  );
}

/** A dense one-line brand row for side lists (trending, new sponsors, related). */
export function BrandRow({ brand, metric }: { brand: BrandCardT; metric?: "90d" | "first" | "30d" }) {
  const m = metric ?? "90d";
  return (
    <PendingLink href={`/brands/${brand.slug}`} className="group flex items-center gap-3 rounded-[14px] px-2 py-2 transition-colors hover:bg-fill-1">
      <BrandLogo name={brand.name} domain={brand.domain} logoUrl={brand.logoUrl} size={32} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[.95rem] font-medium text-ink">{brand.name}</span>
        <span className="block truncate text-xs text-ink-3">{brand.categories[0] ? categoryName(brand.categories[0]) : brand.domain}</span>
      </span>
      <span className="num shrink-0 text-right text-sm text-ink-2">
        {m === "first" ? (
          <span className="text-xs">{fmtDate(brand.firstSeenAt).replace(/, \d{4}$/, "")}</span>
        ) : (
          <>
            {fmtInt(m === "30d" ? brand.sponsorships30d : brand.sponsorships90d)}
            <span className="ml-1 text-[.68rem] text-ink-3">{m === "30d" ? "/30d" : "/90d"}</span>
          </>
        )}
      </span>
    </PendingLink>
  );
}
