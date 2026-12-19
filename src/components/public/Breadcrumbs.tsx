import { PendingLink } from "@/components/ui/PendingLink";
import { breadcrumbLd, type Crumb } from "@/lib/seo/jsonld";
import { JsonLd } from "./JsonLd";

/** Visible trail + BreadcrumbList JSON-LD (Home first; the last crumb is the current page, not a link). */
export function Breadcrumbs({ items }: { items: Crumb[] }) {
  const list = items[0]?.path === "/" ? items : [{ name: "Home", path: "/" }, ...items];
  return (
    <>
      <nav aria-label="Breadcrumb" className="text-sm text-ink-3">
        <ol className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
          {list.map((c, i) => (
            <li key={c.path} className="flex min-w-0 items-center gap-1.5">
              {i > 0 && <span aria-hidden="true" className="text-ink-3/60">/</span>}
              {i < list.length - 1 ? (
                <PendingLink href={c.path} className="hover:text-ink">{c.name}</PendingLink>
              ) : (
                <span aria-current="page" className="truncate text-ink-2">{c.name}</span>
              )}
            </li>
          ))}
        </ol>
      </nav>
      <JsonLd data={breadcrumbLd(list)} />
    </>
  );
}
