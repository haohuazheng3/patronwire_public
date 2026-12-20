import { BLOG_CATEGORIES } from "@/content/blog/categories";
import { allPosts } from "@/lib/public/blog";
import { urlsetXml } from "@/lib/public/xml";
import { absUrl } from "@/lib/seo/meta";

/**
 * Blog sitemap, built once per deploy. Until the first post it is an empty urlset, and the sitemap index
 * (app/sitemap.xml) leaves it out.
 */
export const dynamic = "force-static";

export async function GET() {
  const posts = await allPosts();
  const cats = BLOG_CATEGORIES.filter((c) => posts.some((p) => p.category === c.slug));
  const newest = posts[0] ? posts[0].updatedAt ?? posts[0].publishedAt : null;
  const xml = urlsetXml([
    ...(posts.length ? [{ loc: absUrl("/blog"), lastmod: newest }] : []),
    ...cats.map((c) => {
      const p = posts.find((x) => x.category === c.slug)!;
      return { loc: absUrl(`/blog/${c.slug}`), lastmod: p.updatedAt ?? p.publishedAt };
    }),
    ...posts.map((p) => ({ loc: absUrl(p.path), lastmod: p.updatedAt ?? p.publishedAt })),
  ]);
  return new Response(xml, { headers: { "content-type": "application/xml; charset=utf-8", "cache-control": "public, max-age=0, s-maxage=86400" } });
}
