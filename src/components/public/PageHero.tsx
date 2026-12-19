import type { ReactNode } from "react";

/** The top pane of a public page: eyebrow, serif H1, lede and optional actions/aside. */
export function PageHero({
  eyebrow,
  title,
  lede,
  children,
  aside,
  live = false,
}: {
  eyebrow?: ReactNode;
  title: ReactNode;
  lede?: ReactNode;
  children?: ReactNode;
  aside?: ReactNode;
  live?: boolean;
}) {
  return (
    <section className="pane pane-xl relative overflow-hidden p-6 sm:p-10">
      <div className={aside ? "grid gap-8 lg:grid-cols-[1.5fr_1fr] lg:items-end" : ""}>
        <div>
          {eyebrow && (
            <p className="eyebrow flex items-center gap-2">
              {live && <span className="dot dot-live" aria-hidden="true" />}
              {eyebrow}
            </p>
          )}
          <h1 className="h1 mt-3 text-balance">{title}</h1>
          {lede && <div className="lede mt-4 max-w-2xl">{lede}</div>}
          {children && <div className="mt-6">{children}</div>}
        </div>
        {aside && <div>{aside}</div>}
      </div>
    </section>
  );
}

/** A section heading outside panes (headlines may sit on the field). */
export function SectionHead({ eyebrow, title, action, id }: { eyebrow?: string; title: ReactNode; action?: ReactNode; id?: string }) {
  return (
    <div className="mb-4 flex flex-wrap items-end justify-between gap-3 px-1" id={id}>
      <div>
        {eyebrow && <p className="eyebrow">{eyebrow}</p>}
        <h2 className="h2 mt-1">{title}</h2>
      </div>
      {action}
    </div>
  );
}
