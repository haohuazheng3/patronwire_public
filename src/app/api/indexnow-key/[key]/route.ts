import { env, safeEqual } from "@/lib/env";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * IndexNow key file. next.config rewrites /<8-128 of [A-Za-z0-9-]>.txt here, so https://patronwire.com/<INDEXNOW_KEY>.txt serves the
 * key whichever way the site was built (GitHub Actions also writes public/<key>.txt, which wins when present).
 * The key is public by design; any other name is a plain 404.
 */
export async function GET(_req: Request, ctx: { params: Promise<{ key: string }> }) {
  const { key } = await ctx.params;
  const expected = env.indexNowKey();
  if (!expected || !safeEqual(key, expected)) return new Response("Not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
  return new Response(expected, { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=3600" } });
}
