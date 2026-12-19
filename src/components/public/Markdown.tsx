/** Renders the safe Markdown AST (lib/public/markdown.ts) as React elements — no raw HTML ever. */
import { Fragment, type ReactNode } from "react";
import { PendingLink } from "@/components/ui/PendingLink";
import type { Block, Inline } from "@/lib/public/markdown";

function inline(c: Inline[], key = ""): ReactNode {
  return c.map((x, i) => {
    const k = `${key}${i}`;
    switch (x.t) {
      case "text":
        return <Fragment key={k}>{x.v}</Fragment>;
      case "strong":
        return <strong key={k}>{inline(x.c, `${k}-`)}</strong>;
      case "em":
        return <em key={k}>{inline(x.c, `${k}-`)}</em>;
      case "code":
        return <code key={k}>{x.v}</code>;
      case "link":
        if (x.href.startsWith("/")) return <PendingLink key={k} href={x.href}>{inline(x.c, `${k}-`)}</PendingLink>;
        if (x.href.startsWith("#") || x.href.startsWith("mailto:")) return <a key={k} href={x.href}>{inline(x.c, `${k}-`)}</a>;
        return (
          <a key={k} href={x.href} target="_blank" rel="noopener">
            {inline(x.c, `${k}-`)}
          </a>
        );
    }
  });
}

export function Markdown({ blocks }: { blocks: Block[] }) {
  return (
    <div className="prose-site">
      {blocks.map((b, i) => {
        switch (b.t) {
          case "h": {
            const H = (`h${b.level}` as "h2" | "h3" | "h4");
            return <H key={i} id={b.id} className="scroll-mt-28">{inline(b.c)}</H>;
          }
          case "p":
            return <p key={i}>{inline(b.c)}</p>;
          case "ul":
            return <ul key={i}>{b.items.map((it, j) => <li key={j}>{inline(it)}</li>)}</ul>;
          case "ol":
            return <ol key={i} start={b.start}>{b.items.map((it, j) => <li key={j}>{inline(it)}</li>)}</ol>;
          case "quote":
            return <blockquote key={i} className="my-5 border-l-2 border-line-2 pl-4 italic">{inline(b.c)}</blockquote>;
          case "code":
            return <pre key={i} className="my-5 overflow-x-auto rounded-[var(--r-md)] bg-fill-2 p-4 text-sm"><code>{b.v}</code></pre>;
          case "hr":
            return <hr key={i} className="my-8 border-line" />;
          case "img":
            return (
              <figure key={i} className="my-6">
                {/* eslint-disable-next-line @next/next/no-img-element -- static post images, no optimizer by design */}
                <img src={b.src} alt={b.alt} loading="lazy" className="w-full rounded-[var(--r-lg)]" />
                {b.caption && <figcaption className="mt-2 text-sm text-ink-3">{b.caption}</figcaption>}
              </figure>
            );
          case "table":
            return (
              <div key={i} className="overflow-x-auto">
                <table>
                  <thead><tr>{b.head.map((h, j) => <th key={j}>{inline(h)}</th>)}</tr></thead>
                  <tbody>{b.rows.map((r, j) => <tr key={j}>{r.map((c, k) => <td key={k}>{inline(c)}</td>)}</tr>)}</tbody>
                </table>
              </div>
            );
        }
      })}
    </div>
  );
}
