import { BLOG_CATEGORY_BY_SLUG } from "@/content/blog/categories";
import { allPosts } from "@/lib/public/blog";
import { rssXml } from "@/lib/public/xml";
import { absUrl } from "@/lib/seo/meta";

/** Built once per deploy (posts ship with a deploy). */
export const dynamic = "force-static";

export async function GET() {
  const posts = (await allPosts()).slice(0, 50);
  const xml = rssXml(
    { title: "PatronWire blog", link: absUrl("/blog"), description: "Sponsorship playbooks, brand reports and creator economy data from PatronWire.", self: absUrl("/blog/rss.xml") },
    posts.map((p) => ({ title: p.title, link: absUrl(p.path), description: p.description, pubDate: p.updatedAt ?? p.publishedAt, category: BLOG_CATEGORY_BY_SLUG[p.category]?.name })),
  );
  return new Response(xml, { headers: { "content-type": "application/rss+xml; charset=utf-8", "cache-control": "public, max-age=0, s-maxage=86400" } });
}
