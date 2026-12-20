import { allPosts } from "@/lib/public/blog";
import { getHome, getPrograms, getSitemapIndex } from "@/lib/public/data";
import { indexEntries, partEntries, partIds, partLastmod, sitemapGate } from "@/lib/public/sitemap";
import { sitemapIndexXml } from "@/lib/public/xml";
import { absUrl } from "@/lib/seo/meta";

/** Sitemap index: one file per part (from the hourly SitemapIndex snapshot), plus the blog's once it has a post. */
export const revalidate = 3600;

const BLOG_SITEMAP = "/blog/sitemap.xml";

/**
 * Whether the blog has a post to list. Posts are Markdown files in the source tree; next.config.ts
 * (outputFileTracingIncludes) ships them with this route, so the hourly regeneration reads the same files the build
 * did. No post, no entry: an index line that leads to an empty urlset is reported as a problem by search consoles.
 */
async function blogSitemap(): Promise<{ listed: boolean; lastmod: string | null }> {
  const posts = await allPosts();
  return posts.length > 0 ? { listed: true, lastmod: posts[0].updatedAt ?? posts[0].publishedAt } : { listed: false, lastmod: null };
}

export async function GET() {
  const [sm, home, programs, blog] = await Promise.all([getSitemapIndex(), getHome(), getPrograms(), blogSitemap()]);
  // The index only needs each part's lastmod, so it skips the ~40 platform category snapshots /sitemaps/categories.xml
  // reads: the platform pages it adds carry the run's date, which is also partLastmod's fallback.
  const gate = sitemapGate(home, programs);
  const parts = partIds(sm).map((id) => ({ loc: absUrl(`/sitemaps/${id}.xml`), lastmod: partLastmod(partEntries(id, sm, absUrl, gate), sm?.meta.generatedAt ?? null) }));
  const xml = sitemapIndexXml(indexEntries(parts, { loc: absUrl(BLOG_SITEMAP), ...blog }));
  return new Response(xml, { headers: { "content-type": "application/xml; charset=utf-8" } });
}
