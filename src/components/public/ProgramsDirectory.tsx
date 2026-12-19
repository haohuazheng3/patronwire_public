/**
 * The program directory (/programs and /programs/type/<type>): filters by type, category, pay model and status
 * over the ProgramIndex snapshot, server-side from searchParams. Pay model comes first on every card.
 */
import { PendingLink } from "@/components/ui/PendingLink";
import type { ProgramIndex } from "@/lib/readmodel/types";
import { CATEGORIES, PROGRAM_TYPES } from "@/lib/intel/taxonomy";
import {
  PAY_MODELS,
  PROGRAMS_PER_PAGE,
  filterPrograms,
  hasProgramFilters,
  paginate,
  programHref,
  sortPrograms,
  type ProgramFilters,
} from "@/lib/public/filters";
import { fmtDate, fmtInt, payModelName, PROGRAM_STATUS_LABEL } from "@/lib/public/format";
import { itemListLd } from "@/lib/seo/jsonld";
import { Breadcrumbs } from "./Breadcrumbs";
import { EmptyState } from "./EmptyState";
import { FilterSelect } from "./FilterSelect";
import { Icon } from "./Icon";
import { JsonLd } from "./JsonLd";
import { Pagination } from "./Pagination";
import { ProgramCard } from "./ProgramCard";

export function ProgramsDirectory({ index, f, typeSlug }: { index: ProgramIndex | null; f: ProgramFilters; typeSlug?: string }) {
  const type = typeSlug ? PROGRAM_TYPES.find((t) => t.slug === typeSlug) ?? null : null;
  const base = type ? `/programs/type/${type.slug}` : "/programs";
  const eff: ProgramFilters = type ? { ...f, type: type.slug } : f;
  const all = index?.programs ?? [];
  const results = sortPrograms(filterPrograms(all, eff));
  const page = paginate(results, eff.page, PROGRAMS_PER_PAGE);
  const filtered = hasProgramFilters(f);
  const href = (patch: Partial<ProgramFilters>) => programHref(f, patch, base);
  const openCount = all.filter((p) => p.status === "open" && (!type || type.kinds.includes(p.kind) || type.payModels.includes(p.payModel))).length;

  const crumbs = type ? [{ name: "Programs", path: "/programs" }, { name: type.name, path: base }] : [{ name: "Programs", path: "/programs" }];

  return (
    <div className="container-site pt-8 sm:pt-10">
      <Breadcrumbs items={crumbs} />
      <section className="pane pane-xl mt-4 p-6 sm:p-10">
        <p className="eyebrow">Creator programs</p>
        <h1 className="h1 mt-2 text-balance">
          {type ? type.name : <>Programs that pay creators <em className="serif-em">directly</em></>}
        </h1>
        <p className="lede mt-4 max-w-2xl">
          Brands&apos; own creator, affiliate and ambassador programs and pay-per-view campaigns — every term copied from the program&apos;s page, with the source and the date we checked.
          {openCount > 0 && (
            <>
              {" "}
              <span className="num text-ink">{fmtInt(openCount)}</span> open now.
            </>
          )}
        </p>
        <nav aria-label="Program types" className="mt-6 flex flex-wrap gap-2">
          <PendingLink href="/programs" className="chip" aria-pressed={!type && !f.type}>All types</PendingLink>
          {PROGRAM_TYPES.map((t) => (
            <PendingLink key={t.slug} href={`/programs/type/${t.slug}`} className="chip" aria-pressed={type?.slug === t.slug || f.type === t.slug}>
              {t.name}
            </PendingLink>
          ))}
        </nav>
        <div className="mt-6 grid gap-3 sm:grid-cols-3">
          <FilterSelect
            id="p-category"
            label="Category"
            value={f.category ?? ""}
            options={[{ value: "", label: "All categories", href: href({ category: null }) }, ...CATEGORIES.map((c) => ({ value: c.slug, label: c.name, href: href({ category: c.slug }) }))]}
          />
          <FilterSelect
            id="p-pay"
            label="Pay model"
            value={f.pay ?? ""}
            options={[{ value: "", label: "Any pay model", href: href({ pay: null }) }, ...PAY_MODELS.map((m) => ({ value: m, label: payModelName(m), href: href({ pay: m }) }))]}
          />
          <FilterSelect
            id="p-status"
            label="Status"
            value={f.status ?? ""}
            options={[
              { value: "", label: "Open to join", href: href({ status: null }) },
              ...(["open", "waitlist", "invite_only", "closed"] as const).map((s) => ({ value: s, label: PROGRAM_STATUS_LABEL[s], href: href({ status: s }) })),
              { value: "all", label: "Any status", href: href({ status: "all" }) },
            ]}
          />
        </div>
        {filtered && (
          <PendingLink href={base} className="btn btn-quiet btn-sm mt-4">
            <Icon name="x" size={13} /> Clear filters
          </PendingLink>
        )}
      </section>

      <section className="mt-6">
        {!index ? (
          <EmptyState kind="first-run" />
        ) : page.total === 0 ? (
          <EmptyState
            title={all.length === 0 ? "No programs published yet" : "No program matches these filters"}
            body={all.length === 0 ? "Programs appear here once their terms are read and checked." : "Try another pay model or status."}
            action={filtered ? { href: base, label: "Clear filters" } : undefined}
          />
        ) : (
          <>
            <p className="mb-3 px-1 text-sm text-ink-3">
              Showing <span className="num text-ink-2">{fmtInt(page.from)}–{fmtInt(page.to)}</span> of <span className="num text-ink-2">{fmtInt(page.total)}</span> · updated {fmtDate(index.meta.generatedAt)}
            </p>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {page.items.map((p) => (
                <ProgramCard key={p.slug} program={p} />
              ))}
            </div>
            <Pagination page={page.page} pages={page.pages} href={(n) => href({ page: n })} />
            {!filtered && <JsonLd data={itemListLd(type ? type.name : "Creator programs", page.items.map((p) => ({ name: p.title, path: `/programs/${p.slug}` })), base)} />}
          </>
        )}
      </section>
    </div>
  );
}
