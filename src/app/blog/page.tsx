import type { Metadata } from "next";
import { PendingLink } from "@/components/ui/PendingLink";
import { allPosts, metaOf } from "@/lib/public/blog";
import { pageMeta } from "@/lib/seo/meta";
import { itemListLd } from "@/lib/seo/jsonld";
import { BlogList, BlogNav } from "@/components/public/BlogList";
import { Breadcrumbs } from "@/components/public/Breadcrumbs";
import { JsonLd } from "@/components/public/JsonLd";

export const dynamic = "force-static";

export async function generateMetadata(): Promise<Metadata> {
  const posts = await allPosts();
  return {
    ...pageMeta({
      title: "Blog — sponsorship playbooks and creator economy data",
      description: "Guides for independent creators on finding and pitching sponsors, brand reports written from public sponsorship evidence, and data on the creator economy.",
      path: "/blog",
      indexable: posts.length > 0,
    }),
    alternates: { canonical: "/blog", types: { "application/rss+xml": "/blog/rss.xml" } },
  };
}

export default async function BlogIndex() {
  const posts = (await allPosts()).map(metaOf);
  return (
    <div className="container-site pt-8 sm:pt-10">
      <Breadcrumbs items={[{ name: "Blog", path: "/blog" }]} />
      <section className="pane pane-xl mt-4 p-6 sm:p-10">
        <p className="eyebrow">Blog</p>
        <h1 className="h1 mt-2">Notes from the wire</h1>
        <p className="lede mt-4 max-w-2xl">Playbooks for finding and pitching sponsors, brand reports from the public evidence, and what the data says about the creator economy.</p>
        <BlogNav active={null} />
      </section>
      <section className="mt-6">
        {posts.length > 0 ? (
          <>
            <BlogList posts={posts} />
            <JsonLd data={itemListLd("PatronWire blog", posts.map((p) => ({ name: p.title, path: p.path })), "/blog")} />
          </>
        ) : (
          <div className="pane flex flex-col items-start gap-3 p-6 sm:p-8">
            <p className="font-semibold text-ink">No posts yet.</p>
            <p className="max-w-xl text-sm leading-relaxed text-ink-2">
              The first articles are being written. Meanwhile the data is live: browse <PendingLink href="/brands" className="underline decoration-line-2 underline-offset-4">brands that sponsor creators</PendingLink> or <PendingLink href="/new-sponsors" className="underline decoration-line-2 underline-offset-4">the newest sponsors</PendingLink>.
            </p>
          </div>
        )}
      </section>
    </div>
  );
}
