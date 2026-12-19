import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PendingLink } from "@/components/ui/PendingLink";
import { BLOG_CATEGORIES, BLOG_CATEGORY_BY_SLUG } from "@/content/blog/categories";
import { metaOf, postsIn } from "@/lib/public/blog";
import { pageMeta } from "@/lib/seo/meta";
import { BlogList, BlogNav } from "@/components/public/BlogList";
import { Breadcrumbs } from "@/components/public/Breadcrumbs";

export const dynamic = "force-static";
export const dynamicParams = false;
export function generateStaticParams() {
  return BLOG_CATEGORIES.map((c) => ({ category: c.slug }));
}

type Props = { params: Promise<{ category: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { category } = await params;
  const cat = BLOG_CATEGORY_BY_SLUG[category];
  if (!cat) return { title: "Not found" };
  const posts = await postsIn(category);
  return pageMeta({ title: `${cat.name} — PatronWire blog`, description: cat.description, path: `/blog/${cat.slug}`, indexable: posts.length > 0 });
}

export default async function BlogCategoryPage({ params }: Props) {
  const { category } = await params;
  const cat = BLOG_CATEGORY_BY_SLUG[category];
  if (!cat) notFound();
  const posts = (await postsIn(category)).map(metaOf);
  return (
    <div className="container-site pt-8 sm:pt-10">
      <Breadcrumbs items={[{ name: "Blog", path: "/blog" }, { name: cat.name, path: `/blog/${cat.slug}` }]} />
      <section className="pane pane-xl mt-4 p-6 sm:p-10">
        <p className="eyebrow">Blog</p>
        <h1 className="h1 mt-2">{cat.name}</h1>
        <p className="lede mt-4 max-w-2xl">{cat.description}</p>
        <BlogNav active={cat.slug} />
      </section>
      <section className="mt-6">
        {posts.length > 0 ? (
          <BlogList posts={posts} showCategory={false} />
        ) : (
          <div className="pane p-6 sm:p-8">
            <p className="font-semibold text-ink">Nothing here yet.</p>
            <p className="mt-2 text-sm text-ink-2">
              No {cat.name.toLowerCase()} published so far. <PendingLink href="/blog" className="underline decoration-line-2 underline-offset-4">All posts</PendingLink>
            </p>
          </div>
        )}
      </section>
    </div>
  );
}
