import { getHome, getPrograms, getSitemapIndex } from "@/lib/public/data";
import { partEntries, partIds, partLastmod, sitemapGate } from "@/lib/public/sitemap";
import { sitemapIndexXml } from "@/lib/public/xml";
import { absUrl } from "@/lib/seo/meta";

/** Sitemap index: one file per part (from the hourly SitemapIndex snapshot) plus the blog's. */
export const revalidate = 3600;

export async function GET() {
  const [sm, home, programs] = await Promise.all([getSitemapIndex(), getHome(), getPrograms()]);
  // The index only needs each part's lastmod, so it skips the ~40 platform category snapshots /sitemaps/categories.xml
  // reads: the platform pages it adds carry the run's date, which is also partLastmod's fallback.
  const gate = sitemapGate(home, programs);
  const parts = partIds(sm).map((id) => ({ loc: absUrl(`/sitemaps/${id}.xml`), lastmod: partLastmod(partEntries(id, sm, absUrl, gate), sm?.meta.generatedAt ?? null) }));
  const xml = sitemapIndexXml([...parts, { loc: absUrl("/blog/sitemap.xml") }]);
  return new Response(xml, { headers: { "content-type": "application/xml; charset=utf-8" } });
}
