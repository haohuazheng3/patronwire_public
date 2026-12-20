/**
 * Skeleton modules for a pending navigation (NavSkeleton): the same panes and cards the pages are built from, with
 * .skeleton blocks where the text will be, so the page keeps its shape while it loads. Four page layouts
 * (navState.ts skeletonShape) and the card grid of a result list. Decorative: the caller hides them from assistive
 * technology and marks the region aria-busy instead.
 *
 * .skeleton sets its own radius outside any cascade layer, so a different radius needs the important variant.
 */
import type { SkeletonShape } from "./navState";

const range = (n: number) => Array.from({ length: n }, (_, i) => i);

/** A directory card: logo, name and domain, a chip, tags, the three numbers along the bottom. */
function CardSkeleton() {
  return (
    <div className="card flex flex-col gap-4 p-4 sm:p-5">
      <div className="flex items-start gap-3">
        <div className="skeleton h-11 w-11 shrink-0 !rounded-[12px]" />
        <div className="min-w-0 flex-1 space-y-2 pt-0.5">
          <div className="skeleton h-4 w-3/5" />
          <div className="skeleton h-3 w-2/5" />
        </div>
        <div className="skeleton h-6 w-16 shrink-0 !rounded-full" />
      </div>
      <div className="flex gap-1.5">
        <div className="skeleton h-6 w-20 !rounded-full" />
        <div className="skeleton h-6 w-24 !rounded-full" />
      </div>
      <div className="grid grid-cols-3 gap-2 border-t border-line pt-3">
        {range(3).map((i) => (
          <div key={i} className="space-y-1.5">
            <div className="skeleton h-2.5 w-12" />
            <div className="skeleton h-4 w-8" />
          </div>
        ))}
      </div>
    </div>
  );
}

/** A result list while it loads: the "Showing 1–24 of N" line and a grid of cards. */
export function ResultsSkeleton({ cards = 6 }: { cards?: number }) {
  return (
    <>
      <div className="mb-3 px-1">
        <div className="skeleton h-4 w-44" />
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {range(cards).map((i) => (
          <CardSkeleton key={i} />
        ))}
      </div>
    </>
  );
}

function Crumbs() {
  return <div className="skeleton h-4 w-36" />;
}

/** The top pane of a page: eyebrow, serif headline, two lines of lede, and optionally a row of controls. */
function HeroSkeleton({ controls = 0, className = "" }: { controls?: number; className?: string }) {
  return (
    <div className={`pane pane-xl p-6 sm:p-10 ${className}`}>
      <div className="skeleton h-3 w-28" />
      <div className="skeleton mt-4 h-10 w-4/5 sm:h-14 sm:w-3/5" />
      <div className="skeleton mt-5 h-4 w-full max-w-xl" />
      <div className="skeleton mt-2 h-4 w-2/3 max-w-md" />
      {controls > 0 && (
        <div className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {range(controls).map((i) => (
            <div key={i} className="skeleton h-10 !rounded-full" />
          ))}
        </div>
      )}
    </div>
  );
}

/** A pane of text rows; `rows` lines of varying width. */
function RowsPane({ rows, className = "" }: { rows: number; className?: string }) {
  const widths = ["w-full", "w-11/12", "w-4/5", "w-full", "w-3/4", "w-5/6"];
  return (
    <div className={`pane p-5 sm:p-6 ${className}`}>
      <div className="skeleton h-5 w-40" />
      <div className="mt-4 space-y-3">
        {range(rows).map((i) => (
          <div key={i} className={`skeleton h-4 ${widths[i % widths.length]}`} />
        ))}
      </div>
    </div>
  );
}

/** Directory pages: breadcrumbs, the hero pane with its filters, the card grid. */
function ListPage() {
  return (
    <div className="container-site pt-8 sm:pt-10">
      <Crumbs />
      <HeroSkeleton controls={4} className="mt-4" />
      <div className="mt-6">
        <ResultsSkeleton />
      </div>
    </div>
  );
}

/** Brand, creator and program pages: an identity pane, then a wide column and a side column of panes. */
function DetailPage() {
  return (
    <div className="container-site pt-8 sm:pt-10">
      <Crumbs />
      <div className="pane pane-xl mt-4 p-6 sm:p-10">
        <div className="flex items-start gap-4">
          <div className="skeleton h-14 w-14 shrink-0 !rounded-[16px] sm:h-16 sm:w-16" />
          <div className="min-w-0 flex-1">
            <div className="skeleton h-3 w-24" />
            <div className="skeleton mt-3 h-9 w-3/4 sm:h-12 sm:w-1/2" />
          </div>
        </div>
        <div className="skeleton mt-6 h-4 w-full max-w-xl" />
        <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
          {range(4).map((i) => (
            <div key={i} className="skeleton h-16 !rounded-[16px]" />
          ))}
        </div>
      </div>
      <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <div className="space-y-6">
          <div className="pane p-5 sm:p-6">
            <div className="skeleton h-5 w-40" />
            <div className="skeleton mt-4 h-40 !rounded-[16px]" />
          </div>
          <RowsPane rows={6} />
        </div>
        <div className="space-y-6">
          <RowsPane rows={4} />
          <RowsPane rows={3} />
        </div>
      </div>
    </div>
  );
}

/** Reading pages: one column, a headline and paragraphs in a single pane. */
function DocPage() {
  return (
    <div className="container-narrow pt-8 sm:pt-10">
      <Crumbs />
      <div className="pane pane-xl mt-4 p-6 sm:p-10">
        <div className="skeleton h-3 w-24" />
        <div className="skeleton mt-4 h-10 w-3/4 sm:h-14" />
        <div className="skeleton mt-5 h-4 w-full" />
        <div className="skeleton mt-2 h-4 w-5/6" />
        <div className="mt-8 space-y-3">
          {range(4).map((i) => (
            <div key={i} className={`skeleton h-4 ${i === 3 ? "w-2/3" : "w-full"}`} />
          ))}
        </div>
        <div className="skeleton mt-8 h-6 w-48" />
        <div className="mt-4 space-y-3">
          {range(5).map((i) => (
            <div key={i} className={`skeleton h-4 ${i === 4 ? "w-1/2" : "w-full"}`} />
          ))}
        </div>
      </div>
    </div>
  );
}

/** Everything else (home, pricing, the dashboard, install, stats): a hero pane over a row of modules. */
function DefaultPage() {
  return (
    <div className="container-site pt-6 sm:pt-10">
      <HeroSkeleton />
      <div className="mt-6 grid gap-4 md:grid-cols-3">
        {range(3).map((i) => (
          <RowsPane key={i} rows={4} />
        ))}
      </div>
      <RowsPane rows={5} className="mt-6" />
    </div>
  );
}

export function PageSkeleton({ shape }: { shape: SkeletonShape }) {
  if (shape === "list") return <ListPage />;
  if (shape === "detail") return <DetailPage />;
  if (shape === "doc") return <DocPage />;
  return <DefaultPage />;
}
