import type { ReactNode } from "react";
import { faqLd, type Qa } from "@/lib/seo/jsonld";
import { JsonLd } from "./JsonLd";

/**
 * Visible FAQ + FAQPage JSON-LD from the same items. `rich` lets a question render JSX (links) while the
 * structured data keeps the plain `a` text.
 */
export function Faq({ items, rich, withLd = true, title = "Frequently asked questions", id = "faq" }: { items: Qa[]; rich?: Record<number, ReactNode>; withLd?: boolean; title?: string | null; id?: string }) {
  if (items.length === 0) return null;
  return (
    <section aria-labelledby={`${id}-title`} id={id}>
      {title && <h2 id={`${id}-title`} className="h2 mb-4 px-1">{title}</h2>}
      <div className="pane divide-y divide-[var(--line)] overflow-hidden">
        {items.map((qa, i) => (
          <details key={qa.q} className="group" open={i === 0}>
            <summary className="flex cursor-pointer list-none items-start justify-between gap-4 px-5 py-4 text-left font-medium text-ink sm:px-6 [&::-webkit-details-marker]:hidden">
              <h3 className="text-[1.02rem] leading-snug">{qa.q}</h3>
              <span aria-hidden="true" className="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full bg-fill-2 text-ink-2 transition-transform group-open:rotate-45">+</span>
            </summary>
            <div className="px-5 pb-5 text-[.97rem] leading-relaxed text-ink-2 sm:px-6">{rich?.[i] ?? qa.a}</div>
          </details>
        ))}
      </div>
      {withLd && <JsonLd data={faqLd(items)} />}
    </section>
  );
}
