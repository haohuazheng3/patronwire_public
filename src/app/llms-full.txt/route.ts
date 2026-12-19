import { getHome, getStats } from "@/lib/public/data";
import { llmsFullTxt } from "@/lib/public/llms";
import { absUrl } from "@/lib/seo/meta";

/** The long version of /llms.txt: what PatronWire is, sources, method, pricing, categories, FAQ. */
export const revalidate = 3600;

export async function GET() {
  const [home, stats] = await Promise.all([getHome(), getStats()]);
  return new Response(llmsFullTxt(absUrl, home, stats), { headers: { "content-type": "text/plain; charset=utf-8" } });
}
