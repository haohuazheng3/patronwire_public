import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PendingLink } from "@/components/ui/PendingLink";
import { BLOG_CATEGORY_BY_SLUG } from "@/content/blog/categories";
import { allPosts, getPost, metaOf } from "@/lib/public/blog";
import { toc } from "@/lib/public/markdown";
import { fmtDate } from "@/lib/public/format";
import { absUrl, pageMeta, signInHref } from "@/lib/seo/meta";
import { articleLd } from "@/lib/seo/jsonld";
import { BlogList } from "@/components/public/BlogList";
import { Breadcrumbs } from "@/components/public/Breadcrumbs";
import { JsonLd } from "@/components/public/JsonLd";
import { Markdown } from "@/components/public/Markdown";

export const dynamic = "force-static";
export const dynamicParams = false;
export async function generateStaticParams() {
  return (await allPosts()).map((p) => ({ category: p.category, slug: p.slug }));
}

type Props = { params: Promise<{ category: string; slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { category, slug } = await params;
  const post = await getPost(category, slug);
  if (!post) return { title: "Not found" };
  const base = pageMeta({ title: post.title, description: post.description, path: post.path, ogType: "article" });
  return {
    ...base,
    openGraph: {
      ...base.openGraph,
      type: "article",
      publishedTime: post.publishedAt,
      ...(post.updatedAt ? { modifiedTime: post.updatedAt } : {}),
      ...(post.image ? { images: [{ url: post.image.startsWith("/") ? absUrl(post.image) : post.image, alt: post.imageAlt }] } : {}),
    },
  };
}

export default async function BlogPostPage({ params }: Props) {
  const { category, slug } = await params;
  const post = await getPost(category, slug);
  if (!post) notFound();
  const cat = BLOG_CATEGORY_BY_SLUG[post.category];
  const headings = toc(post.blocks).filter((h) => h.level === 2);
  const more = (await allPosts()).filter((p) => p.path !== post.path && p.category === post.category).slice(0, 2).map(metaOf);

  return (
    <div className="container-site pt-8 sm:pt-10">
      <Breadcrumbs items={[{ name: "Blog", path: "/blog" }, { name: cat?.name ?? post.category, path: `/blog/${post.category}` }, { name: post.title, path: post.path }]} />
      <div className="mt-4 grid gap-6 lg:grid-cols-[minmax(0,1fr)_16rem]">
        <article className="pane pane-xl min-w-0 p-6 sm:p-10">
          <PendingLink href={`/blog/${post.category}`} className="eyebrow hover:text-ink">{cat?.name}</PendingLink>
          <h1 className="h1 mt-2 text-balance">{post.title}</h1>
          <p className="lede mt-4">{post.description}</p>
          <p className="mt-4 text-sm text-ink-3">
            <time dateTime={post.publishedAt}>{fmtDate(post.publishedAt)}</time>
            {post.updatedAt && post.updatedAt !== post.publishedAt && (
              <>
                {" "}· Updated <time dateTime={post.updatedAt}>{fmtDate(post.updatedAt)}</time>
              </>
            )}{" "}
            · {post.readingMinutes} min read
          </p>
          {post.image && (
            // eslint-disable-next-line @next/next/no-img-element -- plain <img>: no image optimisation proxy
            <img src={post.image} alt={post.imageAlt} className="mt-6 w-full rounded-[var(--r-lg)] ring-1 ring-line" loading="eager" />
          )}
          <div className="mt-8 max-w-[68ch]">
            <Markdown blocks={post.blocks} />
          </div>
        </article>
        <aside className="space-y-4 lg:sticky lg:top-24 lg:self-start">
          {headings.length > 2 && (
            <nav aria-label="Contents" className="pane p-5 text-sm">
              <p className="eyebrow mb-2">Contents</p>
              <ul className="space-y-1.5 text-ink-2">
                {headings.map((h) => (
                  <li key={h.id}><a href={`#${h.id}`} className="hover:text-ink">{h.text}</a></li>
                ))}
              </ul>
            </nav>
          )}
          <div className="pane-2 p-5">
            <p className="text-sm font-semibold text-ink">See who sponsors creators like you</p>
            <p className="mt-1.5 text-sm text-ink-2">Free plan, alerts when a brand in your niche starts paying creators.</p>
            <a href={signInHref("/dashboard")} className="btn btn-primary btn-sm mt-3">Start free</a>
          </div>
        </aside>
      </div>
      {more.length > 0 && (
        <section className="mt-10">
          <h2 className="h2 mb-4 px-1">More {cat?.name.toLowerCase()}</h2>
          <BlogList posts={more} showCategory={false} />
        </section>
      )}
      <JsonLd data={articleLd({ title: post.title, description: post.description, path: post.path, publishedAt: post.publishedAt, updatedAt: post.updatedAt, image: post.image, section: cat?.name })} />
    </div>
  );
}
