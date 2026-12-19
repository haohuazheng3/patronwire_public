import type { ReactNode } from "react";
import { fmtDate } from "@/lib/public/format";
import { Breadcrumbs } from "./Breadcrumbs";

/** A text page (legal, methodology, about): breadcrumbs, a hero pane, and the body in a reading-width pane. */
export function ProsePage({ title, eyebrow, lede, path, updated, children, aside }: { title: string; eyebrow?: string; lede?: ReactNode; path: string; updated?: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="container-site pt-8 sm:pt-10">
      <Breadcrumbs items={[{ name: title, path }]} />
      <div className="mt-4 grid gap-6 lg:grid-cols-[minmax(0,1fr)_17rem]">
        <article className="pane pane-xl min-w-0 p-6 sm:p-10">
          {eyebrow && <p className="eyebrow">{eyebrow}</p>}
          <h1 className="h1 mt-2 text-balance">{title}</h1>
          {lede && <div className="lede mt-4">{lede}</div>}
          {updated && <p className="mt-3 text-sm text-ink-3">Last updated <time dateTime={updated}>{fmtDate(updated)}</time></p>}
          <div className="prose-site mt-6 max-w-[68ch] break-words">{children}</div>
        </article>
        {aside && <aside className="space-y-4 lg:sticky lg:top-24 lg:self-start">{aside}</aside>}
      </div>
    </div>
  );
}
