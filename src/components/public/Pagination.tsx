import { ResultsLink } from "@/components/ui/ResultsLink";
import { pageWindow } from "@/lib/public/filters";

/**
 * Numbered pagination with real links (crawlable). `href(n)` builds the URL for page n.
 * Rendered inside the result list it pages: data-results-nav lets the pending-navigation skeleton find that list
 * (components/ui/navState.ts), and ResultsLink keeps its top in view while the next page loads.
 */
export function Pagination({ page, pages, href }: { page: number; pages: number; href: (n: number) => string }) {
  if (pages <= 1) return null;
  return (
    <nav aria-label="Pagination" data-results-nav="" className="mt-8 flex flex-wrap items-center justify-center gap-1.5">
      {page > 1 ? (
        <ResultsLink href={href(page - 1)} rel="prev" className="btn btn-ghost btn-sm">Previous</ResultsLink>
      ) : (
        <span className="btn btn-ghost btn-sm" aria-disabled="true">Previous</span>
      )}
      {pageWindow(page, pages).map((n, i) =>
        n === "…" ? (
          <span key={`gap-${i}`} className="px-1 text-ink-3">…</span>
        ) : n === page ? (
          <span key={n} aria-current="page" className="num grid h-9 min-w-9 place-items-center rounded-full bg-[var(--ink)] px-3 text-sm text-[var(--on-ink)]">{n}</span>
        ) : (
          <ResultsLink key={n} href={href(n)} className="num grid h-9 min-w-9 place-items-center rounded-full px-3 text-sm text-ink-2 hover:bg-fill-2">{n}</ResultsLink>
        ),
      )}
      {page < pages ? (
        <ResultsLink href={href(page + 1)} rel="next" className="btn btn-ghost btn-sm">Next</ResultsLink>
      ) : (
        <span className="btn btn-ghost btn-sm" aria-disabled="true">Next</span>
      )}
    </nav>
  );
}
