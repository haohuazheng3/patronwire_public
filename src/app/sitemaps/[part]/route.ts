import { getHome, getPlatformCategoryBrands, getPrograms, getSitemapIndex } from "@/lib/public/data";
import { parsePart, partEntries, sitemapGate } from "@/lib/public/sitemap";
import { urlsetXml } from "@/lib/public/xml";
import { absUrl } from "@/lib/seo/meta";

/** One sitemap part (/sitemaps/pages.xml, /sitemaps/brands-0.xml, …), cached for an hour. */
export const revalidate = 3600;
export const dynamicParams = true;
export async function generateStaticParams() {
  return [];
}

export async function GET(_req: Request, ctx: { params: Promise<{ part: string }> }) {
  const { part } = await ctx.params;
  const sm = await getSitemapIndex();
  const id = parsePart(part, sm);
  if (!id) return new Response("Not found", { status: 404, headers: { "content-type": "text/plain" } });
  // Only the parts the pages can veto need the extra snapshots (categories: brand counts, including the platform
  // category pages the publisher doesn't list; programs: status).
  const [home, programs, platformBrands] = await Promise.all([
    id === "categories" ? getHome() : null,
    id === "programs" ? getPrograms() : null,
    id === "categories" ? getPlatformCategoryBrands() : null,
  ]);
  return new Response(urlsetXml(partEntries(id, sm, absUrl, sitemapGate(home, programs, platformBrands))), { headers: { "content-type": "application/xml; charset=utf-8" } });
}
