/**
 * One week of new sponsors (brands whose first public sponsorship fell in that ISO week), shared by /new-sponsors
 * (latest week) and /new-sponsors/<week> (archive).
 */
import { PendingLink } from "@/components/ui/PendingLink";
import type { NewSponsorsWeek } from "@/lib/readmodel/types";
import { PUBLIC_DELAY_DAYS } from "@/lib/readmodel/types";
import { categoryName, fmtDate, fmtInt, platformLabel, safeHref, truncate } from "@/lib/public/format";
import { adjacentWeeks, weekRangeLabel, weekTitle } from "@/lib/public/week";
import { itemListLd } from "@/lib/seo/jsonld";
import { BrandLogo } from "./BrandLogo";
import { Breadcrumbs } from "./Breadcrumbs";
import { Tag } from "./Chips";
import { EmptyState } from "./EmptyState";
import { Icon } from "./Icon";
import { JsonLd } from "./JsonLd";

export function NewSponsorsView({ snap, weeks, latest }: { snap: NewSponsorsWeek | null; weeks: string[]; latest: boolean }) {
  const week = snap?.week ?? weeks[0] ?? null;
  const path = latest || !week ? "/new-sponsors" : `/new-sponsors/${week}`;
  const nav = week ? adjacentWeeks(week, weeks) : { prev: null, next: null };
  const crumbs = latest || !week ? [{ name: "New sponsors", path: "/new-sponsors" }] : [{ name: "New sponsors", path: "/new-sponsors" }, { name: weekTitle(week), path }];

  return (
    <div className="container-site pt-8 sm:pt-10">
      <Breadcrumbs items={crumbs} />
      <section className="pane pane-xl mt-4 p-6 sm:p-10">
        <p className="eyebrow flex items-center gap-2">
          {latest && <span className="dot dot-live" aria-hidden="true" />}
          {week ? `${weekTitle(week)} · ${weekRangeLabel(week)}` : "Weekly"}
        </p>
        <h1 className="h1 mt-2 text-balance">
          {latest ? <>The newest <em className="serif-em">sponsors</em></> : <>New sponsors, {week ? weekRangeLabel(week) : ""}</>}
        </h1>
        <p className="lede mt-4 max-w-2xl">
          Brands whose first public sponsorship of a creator we recorded in this week — the earliest moment to pitch them. Published with the {PUBLIC_DELAY_DAYS}-day public delay; paid plans get an alert the day it happens.
        </p>
        {snap && snap.brands.length > 0 && (
          <p className="mt-4 text-sm text-ink-3">
            <span className="num text-ink-2">{fmtInt(snap.brands.length)}</span> new sponsor{snap.brands.length === 1 ? "" : "s"} · updated {fmtDate(snap.meta.generatedAt)}
          </p>
        )}
      </section>

      {!snap ? (
        <EmptyState kind="first-run" className="mt-6" />
      ) : snap.brands.length === 0 ? (
        <EmptyState className="mt-6" title="No new sponsors in this week" body="No brand made its first public sponsorship in this week. That happens; check the archive below." />
      ) : (
        <ol className="mt-6 grid gap-3 md:grid-cols-2">
          {snap.brands.map((b) => {
            const fs = b.firstSponsorship;
            const src = fs ? safeHref(fs.evidenceUrl) ?? safeHref(fs.contentUrl) : null;
            return (
              <li key={b.slug} className="pane flex flex-col gap-4 p-5">
                <PendingLink href={`/brands/${b.slug}`} className="group flex items-center gap-3">
                  <BrandLogo name={b.name} domain={b.domain} logoUrl={b.logoUrl} size={44} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold text-ink group-hover:underline group-hover:decoration-line-2 group-hover:underline-offset-4">{b.name}</span>
                    <span className="block truncate text-sm text-ink-3">{b.domain}</span>
                  </span>
                  <Icon name="right" size={16} className="text-ink-3" />
                </PendingLink>
                <div className="flex flex-wrap gap-1.5">
                  {b.categories.slice(0, 2).map((c) => (
                    <Tag key={c}>{categoryName(c)}</Tag>
                  ))}
                  {b.platforms.slice(0, 3).map((p) => (
                    <Tag key={p}>{platformLabel(p)}</Tag>
                  ))}
                </div>
                {fs && (
                  <div className="rounded-[var(--r-md)] bg-fill-1 p-3.5 ring-1 ring-line">
                    <p className="text-xs text-ink-3">
                      First seen <time dateTime={fs.observedAt}>{fmtDate(fs.observedAt)}</time> on{" "}
                      <PendingLink href={`/creators/${fs.creator.slug}`} className="text-ink-2 underline decoration-line-2 underline-offset-4">{fs.creator.title}</PendingLink>
                    </p>
                    {fs.evidence && <p className="mt-1.5 text-sm leading-relaxed text-ink-2 wrap-anywhere">“{truncate(fs.evidence, 200)}”</p>}
                    {src && (
                      <a href={src} target="_blank" rel="noopener nofollow ugc" className="mt-1.5 inline-flex items-center gap-1 text-sm font-medium text-accent-text hover:underline hover:underline-offset-4">
                        Source <Icon name="arrow" size={12} />
                      </a>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      )}

      {(nav.prev || nav.next) && (
        <nav aria-label="Weeks" className="mt-6 flex justify-between gap-3">
          {nav.prev ? (
            <PendingLink href={`/new-sponsors/${nav.prev}`} className="btn btn-ghost btn-sm"><Icon name="left" size={14} /> {weekTitle(nav.prev)}</PendingLink>
          ) : <span />}
          {nav.next ? (
            <PendingLink href={nav.next === weeks[0] ? "/new-sponsors" : `/new-sponsors/${nav.next}`} className="btn btn-ghost btn-sm">{weekTitle(nav.next)} <Icon name="right" size={14} /></PendingLink>
          ) : <span />}
        </nav>
      )}

      {weeks.length > 1 && (
        <section className="mt-10">
          <h2 className="eyebrow mb-3 px-1">Archive</h2>
          <div className="flex flex-wrap gap-2">
            {weeks.map((w) => (
              <PendingLink key={w} href={`/new-sponsors/${w}`} className="chip" aria-pressed={w === week && !latest}>
                {weekRangeLabel(w)}
              </PendingLink>
            ))}
          </div>
        </section>
      )}
      {snap && <JsonLd data={itemListLd(`New sponsors, ${weekRangeLabel(snap.week)}`, snap.brands.map((b) => ({ name: b.name, path: `/brands/${b.slug}` })), path)} />}
    </div>
  );
}
