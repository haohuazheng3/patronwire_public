/**
 * One category, three scopes: /sponsors/<cat> (every platform), /podcast-sponsors/<cat>, /newsletter-sponsors/<cat>.
 * Ranked brands, new sponsors, brands that pay small creators, recent evidence and open programs — all from the
 * CategorySnapshot. Fewer than 5 brands → noindex,follow (set by the route's metadata).
 */
import type { Metadata } from "next";
import { PendingLink } from "@/components/ui/PendingLink";
import type { CategorySnapshot } from "@/lib/readmodel/types";
import { CATEGORIES, type Category } from "@/lib/intel/taxonomy";
import { PUBLIC_DELAY_DAYS } from "@/lib/readmodel/types";
import {
  categoryDescription,
  categoryFaq,
  categoryIndexable,
  categoryPath,
  categoryTitle,
  scopeBase,
  type CategoryScope,
} from "@/lib/public/categoryCopy";
import { fmtDate, fmtInt } from "@/lib/public/format";
import { pageMeta } from "@/lib/seo/meta";
import { itemListLd } from "@/lib/seo/jsonld";
import { BrandLogo } from "./BrandLogo";
import { BrandRow } from "./BrandCard";
import { Breadcrumbs } from "./Breadcrumbs";
import { MomentumChip } from "./Chips";
import { EmptyState } from "./EmptyState";
import { Faq } from "./Faq";
import { JsonLd } from "./JsonLd";
import { ProgramCard } from "./ProgramCard";
import { SponsorshipRows } from "./SponsorshipRows";
import { StatStrip } from "./StatStrip";

const SCOPE_LABEL: Record<CategoryScope, string> = { all: "All platforms", podcast: "Podcasts", newsletter: "Newsletters" };
const INDEX_LABEL: Record<CategoryScope, string> = { all: "Sponsors by category", podcast: "Podcast sponsors", newsletter: "Newsletter sponsors" };
/** Platform pages rank and count only that platform's sponsorships (the snapshot's cards carry countsScope). */
const RANK_NOTE: Record<CategoryScope, string> = {
  all: "Sponsorships in the last 90 days · creators paid",
  podcast: "Podcast sponsorships in the last 90 days · podcasts paid",
  newsletter: "Newsletter sponsorships in the last 90 days · newsletters paid",
};
const CREATOR_NOUN: Record<CategoryScope, [string, string]> = { all: ["creator", "creators"], podcast: ["podcast", "podcasts"], newsletter: ["newsletter", "newsletters"] };

export function categoryMetadata(scope: CategoryScope, cat: Category, snap: CategorySnapshot | null): Metadata {
  return pageMeta({
    title: categoryTitle(scope, cat).meta,
    description: categoryDescription(scope, cat, snap),
    path: categoryPath(scope, cat.slug),
    indexable: categoryIndexable(snap),
  });
}

export function CategoryPage({ scope, cat, snap }: { scope: CategoryScope; cat: Category; snap: CategorySnapshot | null }) {
  const path = categoryPath(scope, cat.slug);
  const t = categoryTitle(scope, cat);
  const faq = snap ? categoryFaq(scope, cat, snap) : [];
  const ranked = snap?.brands ?? [];

  return (
    <div className="container-site pt-8 sm:pt-10">
      <Breadcrumbs items={[{ name: INDEX_LABEL[scope], path: scopeBase(scope) }, { name: cat.name, path }]} />
      <section className="pane pane-xl mt-4 p-6 sm:p-10">
        <p className="eyebrow">{SCOPE_LABEL[scope]} · {cat.name}</p>
        <h1 className="h1 mt-2 text-balance">{t.h1}</h1>
        <p className="lede mt-4 max-w-2xl">
          {cat.blurb} Ranked by {scope === "all" ? "sponsorships" : `${scope} sponsorships`} in the last 90 days, from public disclosures.
        </p>
        <nav aria-label="Platform" className="mt-6 flex flex-wrap gap-2">
          {(["all", "podcast", "newsletter"] as CategoryScope[]).map((s) => (
            <PendingLink key={s} href={categoryPath(s, cat.slug)} className="chip" aria-pressed={s === scope}>
              {SCOPE_LABEL[s]}
            </PendingLink>
          ))}
        </nav>
        {snap && (
          <StatStrip
            className="mt-8"
            items={[
              { label: "Brands", value: snap.stats.brands },
              { label: scope === "all" ? "Sponsorships · 90 days" : `${SCOPE_LABEL[scope]} sponsorships · 90 days`, value: snap.stats.sponsorships90d },
              { label: `${scope === "all" ? "Creators" : SCOPE_LABEL[scope]} paid · 90 days`, value: snap.stats.creators90d },
              { label: "Open programs", value: snap.stats.programsOpen },
            ]}
          />
        )}
        {snap && <p className="mt-3 text-xs text-ink-3">Updated {fmtDate(snap.meta.generatedAt)}</p>}
      </section>

      {!snap ? (
        <EmptyState kind="first-run" className="mt-6" />
      ) : ranked.length === 0 ? (
        <EmptyState
          className="mt-6"
          title={`No ${cat.name} brands in the public record yet`}
          body="This page fills in as the hourly runs find sponsorships in this category."
          action={{ href: "/brands", label: "Browse all brands" }}
        />
      ) : (
        <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
          <section className="pane min-w-0 overflow-hidden" aria-labelledby="ranking">
            <div className="px-5 pb-2 pt-5 sm:px-6">
              <h2 id="ranking" className="h3">Most active {cat.name} sponsors</h2>
              <p className="mt-1 text-xs text-ink-3">{RANK_NOTE[scope]}</p>
            </div>
            <ol className="divide-y divide-[var(--line)]">
              {ranked.slice(0, 50).map((b, i) => (
                <li key={b.slug}>
                  <PendingLink href={`/brands/${b.slug}`} className="grid grid-cols-[2rem_auto_minmax(0,1fr)_auto] items-center gap-3 px-5 py-3 hover:bg-fill-1 sm:px-6">
                    <span className="num text-sm text-ink-3">{i + 1}</span>
                    <BrandLogo name={b.name} domain={b.domain} logoUrl={b.logoUrl} size={34} />
                    <span className="min-w-0">
                      <span className="block truncate font-medium text-ink">{b.name}</span>
                      <span className="flex items-center gap-2 text-xs text-ink-3">
                        <span className="truncate">{b.domain}</span>
                        {b.smallCreatorFriendly && <span className="hidden sm:inline">· pays small creators</span>}
                      </span>
                    </span>
                    <span className="flex items-center gap-3">
                      <span className="hidden sm:block"><MomentumChip momentum={b.momentum} /></span>
                      <span className="num min-w-[4.5rem] text-right text-sm text-ink">
                        {fmtInt(b.sponsorships90d)}
                        <span className="block whitespace-nowrap text-[.7rem] text-ink-3">
                          {fmtInt(b.creators90d)} {CREATOR_NOUN[scope][b.creators90d === 1 ? 0 : 1]}
                        </span>
                      </span>
                    </span>
                  </PendingLink>
                </li>
              ))}
            </ol>
            {ranked.length > 50 && (
              <div className="px-5 py-4 sm:px-6">
                <PendingLink href={`/brands?category=${cat.slug}${scope !== "all" ? `&platform=${scope}` : ""}`} className="btn btn-ghost btn-sm">
                  All {fmtInt(ranked.length)} brands
                </PendingLink>
              </div>
            )}
          </section>

          <aside className="flex min-w-0 flex-col gap-6">
            {snap.newBrands.length > 0 && (
              <section className="pane p-4 sm:p-5">
                <h2 className="eyebrow mb-2 px-2">New sponsors · 60 days</h2>
                {snap.newBrands.slice(0, 6).map((b) => (
                  <BrandRow key={b.slug} brand={b} metric="first" />
                ))}
              </section>
            )}
            {snap.smallCreatorBrands.length > 0 && (
              <section className="pane p-4 sm:p-5">
                <h2 className="eyebrow mb-1 px-2">Pays small creators</h2>
                <p className="mb-2 px-2 text-xs text-ink-3">Sponsored a creator under 10k in the last 180 days</p>
                {snap.smallCreatorBrands.slice(0, 6).map((b) => (
                  <BrandRow key={b.slug} brand={b} />
                ))}
              </section>
            )}
          </aside>
        </div>
      )}

      {snap && snap.recent.length > 0 && (
        <section className="pane mt-6 min-w-0 overflow-hidden" aria-labelledby="recent">
          <div className="flex flex-wrap items-baseline justify-between gap-2 px-5 pb-2 pt-5 sm:px-6">
            <h2 id="recent" className="h3">Recent {cat.name} sponsorships</h2>
            <span className="text-xs text-ink-3">Delayed {PUBLIC_DELAY_DAYS} days</span>
          </div>
          <SponsorshipRows rows={snap.recent.slice(0, 10)} show="both" />
        </section>
      )}

      {snap && snap.programs.length > 0 && (
        <section className="mt-10" aria-labelledby="cat-programs">
          <h2 id="cat-programs" className="h2 mb-4 px-1">{cat.name} creator programs</h2>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {snap.programs.slice(0, 9).map((p) => (
              <ProgramCard key={p.slug} program={p} />
            ))}
          </div>
        </section>
      )}

      {faq.length > 0 && (
        <div className="mt-10">
          <Faq items={faq} title={`${t.h1}: questions`} />
        </div>
      )}

      <section className="mt-10">
        <h2 className="eyebrow mb-3 px-1">Other categories</h2>
        <div className="flex flex-wrap gap-2">
          {CATEGORIES.filter((c) => c.slug !== cat.slug).map((c) => (
            <PendingLink key={c.slug} href={categoryPath(scope, c.slug)} className="chip">
              {c.name}
            </PendingLink>
          ))}
        </div>
      </section>
      {snap && <JsonLd data={itemListLd(t.h1, ranked.slice(0, 50).map((b) => ({ name: b.name, path: `/brands/${b.slug}` })), path)} />}
    </div>
  );
}

/** The index page of a scope: every category with its counts (from the home snapshot when available). */
export function CategoryIndex({ scope, counts }: { scope: CategoryScope; counts: Record<string, { brands: number; sponsorships90d: number }> }) {
  const title = scope === "all" ? "Sponsors by category" : scope === "podcast" ? "Podcast sponsors by category" : "Newsletter sponsors by category";
  const lede =
    scope === "all"
      ? "Which brands sponsor creators in each niche — ranked by recent activity, with the evidence."
      : scope === "podcast"
        ? "Which brands sponsor podcasts in each category, from show notes and disclosed ad reads."
        : "Which brands sponsor newsletters in each category, from sponsor blocks and paid links.";
  return (
    <div className="container-site pt-8 sm:pt-10">
      <Breadcrumbs items={[{ name: INDEX_LABEL[scope], path: scopeBase(scope) }]} />
      <section className="pane pane-xl mt-4 p-6 sm:p-10">
        <p className="eyebrow">{SCOPE_LABEL[scope]}</p>
        <h1 className="h1 mt-2">{title}</h1>
        <p className="lede mt-4 max-w-2xl">{lede}</p>
        <nav aria-label="Platform" className="mt-6 flex flex-wrap gap-2">
          {(["all", "podcast", "newsletter"] as CategoryScope[]).map((s) => (
            <PendingLink key={s} href={scopeBase(s)} className="chip" aria-pressed={s === scope}>
              {SCOPE_LABEL[s]}
            </PendingLink>
          ))}
        </nav>
      </section>
      <div className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {CATEGORIES.map((c) => {
          const n = counts[c.slug];
          return (
            <PendingLink key={c.slug} href={categoryPath(scope, c.slug)} className="card lift flex flex-col gap-2 p-5">
              <span className="font-semibold text-ink">{c.name}</span>
              <span className="text-sm leading-relaxed text-ink-2">{c.blurb}</span>
              {scope === "all" && n && n.brands > 0 && (
                <span className="mt-auto pt-2 text-xs text-ink-3">
                  <span className="num">{fmtInt(n.brands)}</span> brands{n.sponsorships90d > 0 && <> · <span className="num">{fmtInt(n.sponsorships90d)}</span> sponsorships in 90 days</>}
                </span>
              )}
            </PendingLink>
          );
        })}
      </div>
      <JsonLd data={itemListLd(title, CATEGORIES.map((c) => ({ name: c.name, path: categoryPath(scope, c.slug) })), scopeBase(scope))} />
    </div>
  );
}
