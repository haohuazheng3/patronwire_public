"use client";
/**
 * The dashboard's section block: a floating pane whose header row (icon, title, one-line summary, chevron) folds the
 * body away. Sections sharing a `group` are an accordion: opening one folds the others, so a tab is a short list of
 * rows with at most one body open. openSection(id) or a link to #id opens one and brings it into view.
 * Ported from a sibling product.
 */
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";

const OPEN_REQUEST = "pw:open-section";
const OPENED = "pw:section-opened";

export function openSection(id: string) {
  window.dispatchEvent(new CustomEvent(OPEN_REQUEST, { detail: id }));
}

export function Section({ id, title, summary, badge, defaultOpen = false, group, icon, status, children }: {
  id: string;
  title: ReactNode;
  summary?: ReactNode;
  badge?: ReactNode;
  defaultOpen?: boolean;
  group?: string;
  icon?: ReactNode;
  status?: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const bodyId = useId();
  const root = useRef<HTMLElement>(null);
  const reveal = useRef<"near" | "start" | null>(null);

  const show = useCallback((how: "near" | "start") => {
    reveal.current = how;
    setOpen(true);
    if (group) window.dispatchEvent(new CustomEvent(OPENED, { detail: { group, id } }));
  }, [group, id]);

  useEffect(() => {
    const fromHash = () => {
      if (window.location.hash === `#${id}`) show("start");
    };
    const t = window.setTimeout(fromHash, 0);
    window.addEventListener("hashchange", fromHash);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener("hashchange", fromHash);
    };
  }, [id, show]);
  useEffect(() => {
    const onRequest = (e: Event) => {
      if ((e as CustomEvent<string>).detail === id) show("start");
    };
    const onOpened = (e: Event) => {
      const d = (e as CustomEvent<{ group: string; id: string }>).detail;
      if (group && d.group === group && d.id !== id) setOpen(false);
    };
    window.addEventListener(OPEN_REQUEST, onRequest);
    window.addEventListener(OPENED, onOpened);
    return () => {
      window.removeEventListener(OPEN_REQUEST, onRequest);
      window.removeEventListener(OPENED, onOpened);
    };
  }, [id, group, show]);
  useEffect(() => {
    const how = reveal.current;
    if (!open || !how) return;
    reveal.current = null;
    const el = root.current;
    if (!el) return;
    const box = el.getBoundingClientRect();
    if (how === "start" || box.top < 96 || box.bottom > window.innerHeight) {
      const smooth = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      el.scrollIntoView({ behavior: smooth ? "smooth" : "auto", block: "start" });
    }
  }, [open]);

  return (
    <section id={id} ref={root} data-open={open} className="pane scroll-mt-28 overflow-hidden">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => (open ? setOpen(false) : show("near"))}
        className="flex w-full items-center gap-3 px-4 py-4 text-start transition-colors hover:bg-fill-1 sm:px-5"
      >
        {icon != null && (
          <span aria-hidden className={`grid h-10 w-10 shrink-0 place-items-center rounded-md transition-colors ${open ? "bg-ink text-on-ink" : "bg-fill-2 text-ink-2"}`}>
            {icon}
          </span>
        )}
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span className="text-[1.0625rem] font-semibold leading-6">{title}</span>
            {badge}
          </span>
          {(status != null || summary != null) && (
            <span className="mt-0.5 flex min-w-0 items-center gap-2 text-sm text-ink-3">
              {status != null && <span className="shrink-0">{status}</span>}
              {summary != null && <span className="min-w-0 truncate">{summary}</span>}
            </span>
          )}
        </span>
        <svg viewBox="0 0 20 20" className={`h-5 w-5 shrink-0 text-ink-3 transition-transform ${open ? "rotate-180" : ""}`} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M5 7.5l5 5 5-5" />
        </svg>
      </button>
      <div id={bodyId} hidden={!open} className="border-t border-line px-4 pb-5 pt-4 sm:px-5">
        {children}
      </div>
    </section>
  );
}

/** A count chip for a title. */
export function Count({ n }: { n: number }) {
  return <span className={`num rounded-full px-2 py-0.5 text-xs font-semibold ${n > 0 ? "bg-ink text-on-ink" : "bg-fill-2 text-ink-3"}`}>{n}</span>;
}
