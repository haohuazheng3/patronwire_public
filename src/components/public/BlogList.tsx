/** Post cards for /blog and /blog/<category>. */
import { PendingLink } from "@/components/ui/PendingLink";
import type { BlogPostMeta } from "@/lib/public/blog";
import { BLOG_CATEGORY_BY_SLUG } from "@/content/blog/categories";
import { fmtDate } from "@/lib/public/format";

export function BlogList({ posts, showCategory = true }: { posts: BlogPostMeta[]; showCategory?: boolean }) {
  return (
    <ul className="grid gap-3 md:grid-cols-2">
      {posts.map((p) => (
        <li key={p.path}>
          <PendingLink href={p.path} className="card lift flex h-full flex-col gap-2 p-5 sm:p-6">
            <span className="flex flex-wrap items-center gap-2 text-xs text-ink-3">
              {showCategory && <span className="eyebrow !text-[.68rem]">{BLOG_CATEGORY_BY_SLUG[p.category]?.name ?? p.category}</span>}
              <time dateTime={p.publishedAt}>{fmtDate(p.publishedAt)}</time>
              <span aria-hidden="true">·</span>
              <span>{p.readingMinutes} min read</span>
            </span>
            <span className="h3 text-balance">{p.title}</span>
            <span className="text-[.95rem] leading-relaxed text-ink-2">{p.description}</span>
          </PendingLink>
        </li>
      ))}
    </ul>
  );
}

export function BlogNav({ active }: { active: string | null }) {
  return (
    <nav aria-label="Blog categories" className="mt-6 flex flex-wrap gap-2">
      <PendingLink href="/blog" className="chip" aria-pressed={active === null}>All</PendingLink>
      {Object.values(BLOG_CATEGORY_BY_SLUG).map((c) => (
        <PendingLink key={c.slug} href={`/blog/${c.slug}`} className="chip" aria-pressed={active === c.slug}>
          {c.name}
        </PendingLink>
      ))}
    </nav>
  );
}
