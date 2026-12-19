import { getHome, getStats } from "@/lib/public/data";
import { llmsTxt } from "@/lib/public/llms";
import { absUrl } from "@/lib/seo/meta";

/** https://llmstxt.org — refreshed hourly from the published snapshots. */
export const revalidate = 3600;

export async function GET() {
  const [home, stats] = await Promise.all([getHome(), getStats()]);
  return new Response(llmsTxt(absUrl, home, stats), { headers: { "content-type": "text/plain; charset=utf-8" } });
}
