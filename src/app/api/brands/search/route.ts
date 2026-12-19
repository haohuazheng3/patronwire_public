/**
 * GET /api/brands/search?q=no&limit=10 → { results: {slug,name,domain,categories,sponsorships90d}[] }
 * (docs/contracts.md). Public typeahead over the BrandIndex snapshot in the object store — never Neon.
 * Cached at the edge for five minutes per query.
 */
import { getBrandIndex } from "@/lib/public/data";
import { searchBrands } from "@/lib/public/filters";

export const dynamic = "force-dynamic";

const PUBLIC_CACHE = { "cache-control": "public, max-age=60, s-maxage=300, stale-while-revalidate=3600" };

export async function GET(req: Request) {
  const sp = new URL(req.url).searchParams;
  const q = (sp.get("q") ?? "").trim();
  const limitRaw = Number.parseInt(sp.get("limit") ?? "10", 10);
  const limit = Number.isFinite(limitRaw) ? Math.min(25, Math.max(1, limitRaw)) : 10;
  if (q.length > 80) return Response.json({ error: "bad_request", detail: "q" }, { status: 400 });
  if (!q) return Response.json({ results: [] }, { headers: PUBLIC_CACHE });
  const index = await getBrandIndex();
  const results = index ? searchBrands(index.brands, q, limit) : [];
  return Response.json({ results }, { headers: PUBLIC_CACHE });
}
