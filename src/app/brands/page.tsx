import type { Metadata } from "next";
import { PendingLink } from "@/components/ui/PendingLink";
import { getBrandIndex } from "@/lib/public/data";
import {
  BRAND_SORTS,
  BRANDS_PER_PAGE,
  brandHref,
  filterBrands,
  hasBrandFilters,
  paginate,
  parseBrandFilters,
  sortBrands,
  type SearchParams,
} from "@/lib/public/filters";
import { CATEGORIES, PLATFORMS } from "@/lib/intel/taxonomy";
import { categoryName, fmtInt, MOMENTUM_LABEL, platformName } from "@/lib/public/format";
import { clampDescription, fitTitle, pageRobots, socialMeta } from "@/lib/seo/meta";
import { itemListLd } from "@/lib/seo/jsonld";
import { BrandCard } from "@/components/public/BrandCard";
import { Breadcrumbs } from "@/components/public/Breadcrumbs";
import { EmptyState } from "@/components/public/EmptyState";
import { FilterSelect } from "@/components/public/FilterSelect";
import { Icon } from "@/components/public/Icon";
import { JsonLd } from "@/components/public/JsonLd";
import { Pagination } from "@/components/public/Pagination";

// No `revalidate`: the page reads searchParams (filters, search, paging), so it renders per request. It reads only
// the object-store snapshot through the data cache, never the database.

type Props = { searchParams: Promise<SearchParams> };

export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  const f = parseBrandFilters(await searchParams);
  const filtered = hasBrandFilters(f);
  const cat = f.category ? categoryName(f.category) : null;
  const title = cat ? fitTitle([`${cat} brands that sponsor creators`, `${cat} brands`]) : "Brands that sponsor creators — directory";
  const description = clampDescription(
    cat
      ? `${cat} brands sponsoring podcasts, newsletters and creators, ranked by sponsorships in the last 90 days, with the public evidence for each.`
      : "Every brand PatronWire has seen sponsoring podcasts and newsletters: who is active now, who is new and who runs an open program, with the public evidence.",
  );
  const canonical = !filtered && f.page > 1 ? `/brands?page=${f.page}` : "/brands";
  const robots = pageRobots(!filtered);
  return {
    title,
    description,
    alternates: { canonical },
    ...socialMeta({ title, description, path: canonical }),
    ...(robots ? { robots } : {}),
  };
}

export default async function BrandsPage({ searchParams }: Props) {
  const f = parseBrandFilters(await searchParams);
  const index = await getBrandIndex();
  const all = index?.brands ?? [];
  const results = sortBrands(filterBrands(all, f), f.sort);
  const page = paginate(results, f.page, BRANDS_PER_PAGE);
  const filtered = hasBrandFilters(f);

  const toggles: { key: "small" | "program"; label: string; title: string; on: boolean }[] = [
    { key: "small", label: "Pays small creators", title: "Sponsored a creator with a known audience under 10k in the last 180 days. Sizes come only from public signals, so many creators' size is unknown.", on: f.small },
    { key: "program", label: "Has an open program", title: "Runs an open creator, affiliate or ambassador program", on: f.program },
  ];

  return (
    <div className="container-site pt-8 sm:pt-10">
      <Breadcrumbs items={[{ name: "Brands", path: "/brands" }]} />
      <section className="pane pane-xl mt-4 p-6 sm:p-10">
        <p className="eyebrow">Brand directory</p>
        <h1 className="h1 mt-2 text-balance">
          {f.category ? <>{categoryName(f.category)} brands that <em className="serif-em">sponsor creators</em></> : <>Brands that <em className="serif-em">sponsor creators</em></>}
        </h1>
        <p className="lede mt-4 max-w-2xl">
          Every brand we&apos;ve seen paying podcasts, newsletters and creators, built from public evidence.
          {index && all.length > 0 && (
            <>
              {" "}
              <span className="num text-ink">{fmtInt(all.length)}</span> brands so far.
            </>
          )}
        </p>

        {/* Search works without JavaScript: a plain GET form that keeps the other filters. */}
        <form action="/brands" method="get" role="search" className="mt-6 flex max-w-xl items-center gap-2">
          <label htmlFor="brand-q" className="sr-only">Search brands</label>
          <div className="relative flex-1">
            <Icon name="search" size={16} className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-ink-3" />
            <input id="brand-q" name="q" defaultValue={f.q} placeholder="Search a brand or domain" className="input !rounded-full !pl-10" maxLength={80} autoComplete="off" />
          </div>
          {f.category && <input type="hidden" name="category" value={f.category} />}
          {f.platform && <input type="hidden" name="platform" value={f.platform} />}
          {f.momentum && <input type="hidden" name="momentum" value={f.momentum} />}
          {f.small && <input type="hidden" name="small" value="1" />}
          {f.program && <input type="hidden" name="program" value="1" />}
          {f.sort !== "active" && <input type="hidden" name="sort" value={f.sort} />}
          <button type="submit" className="btn btn-ink">Search</button>
        </form>

        <div className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <FilterSelect
            id="f-category"
            label="Category"
            value={f.category ?? ""}
            options={[{ value: "", label: "All categories", href: brandHref(f, { category: null }) }, ...CATEGORIES.map((c) => ({ value: c.slug, label: c.name, href: brandHref(f, { category: c.slug }) }))]}
          />
          <FilterSelect
            id="f-platform"
            label="Platform"
            value={f.platform ?? ""}
            options={[{ value: "", label: "All platforms", href: brandHref(f, { platform: null }) }, ...PLATFORMS.map((p) => ({ value: p.id, label: p.name, href: brandHref(f, { platform: p.id }) }))]}
          />
          <FilterSelect
            id="f-momentum"
            label="Momentum"
            value={f.momentum ?? ""}
            options={[
              { value: "", label: "Any momentum", href: brandHref(f, { momentum: null }) },
              ...(["active", "new", "cooling", "dormant"] as const).map((m) => ({ value: m, label: MOMENTUM_LABEL[m].label, href: brandHref(f, { momentum: m }) })),
            ]}
          />
          <FilterSelect id="f-sort" label="Sort" value={f.sort} options={BRAND_SORTS.map((s) => ({ value: s.id, label: s.label, href: brandHref(f, { sort: s.id }) }))} />
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          {toggles.map((t) => (
            <PendingLink key={t.key} href={brandHref(f, { [t.key]: !t.on })} className="chip" aria-pressed={t.on} title={t.title} scroll={false}>
              {t.on && <Icon name="check" size={13} />}
              {t.label}
            </PendingLink>
          ))}
          {filtered && (
            <PendingLink href="/brands" className="btn btn-quiet btn-sm">
              <Icon name="x" size={13} /> Clear filters
            </PendingLink>
          )}
        </div>
      </section>

      <section className="mt-6" aria-live="polite">
        {!index ? (
          <EmptyState kind="first-run" />
        ) : page.total === 0 ? (
          <EmptyState
            title={all.length === 0 ? "No brands published yet" : "No brand matches these filters"}
            body={
              all.length === 0
                ? "The directory fills in as the hourly runs find sponsorships."
                : f.small
                  ? "“Pays small creators” only counts creators whose audience count is public, and most podcasts and newsletters don’t publish one, so few brands qualify yet. Try removing it."
                  : "Try removing a filter or searching for a shorter name."
            }
            action={filtered ? { href: "/brands", label: "Clear filters" } : undefined}
          />
        ) : (
          <>
            <p className="mb-3 px-1 text-sm text-ink-3">
              Showing <span className="num text-ink-2">{fmtInt(page.from)}–{fmtInt(page.to)}</span> of <span className="num text-ink-2">{fmtInt(page.total)}</span>
              {f.platform && <> · {platformName(f.platform)}</>}
            </p>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {page.items.map((b) => (
                <BrandCard key={b.slug} brand={b} />
              ))}
            </div>
            <Pagination page={page.page} pages={page.pages} href={(n) => brandHref(f, { page: n })} />
            {!filtered && <JsonLd data={itemListLd("Brands that sponsor creators", page.items.map((b) => ({ name: b.name, path: `/brands/${b.slug}` })), page.page > 1 ? `/brands?page=${page.page}` : "/brands")} />}
          </>
        )}
      </section>

      <section className="mt-10">
        <h2 className="eyebrow mb-3 px-1">Browse by category</h2>
        <div className="flex flex-wrap gap-2">
          {CATEGORIES.map((c) => (
            <PendingLink key={c.slug} href={`/sponsors/${c.slug}`} className="chip">
              {c.name}
            </PendingLink>
          ))}
        </div>
      </section>
    </div>
  );
}
