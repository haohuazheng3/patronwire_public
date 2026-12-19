/**
 * GET /api/live/brand/[slug] → { fresh: SponsorshipRow[] } — the brand's sponsorships inside the public delay
 * window (docs/contracts.md). Paid plans only: Free → 402, visitors → 401.
 */
import { auth } from "@clerk/nextjs/server";
import { ensureUser, unauthorized } from "@/lib/auth";
import { getEntitlements } from "@/lib/entitlements";
import { badRequest, dbMissing, guarded, limitReached, notFoundJson, privateJson, slugOk } from "@/lib/public/api";
import { brandBySlug, freshBrandRows } from "@/lib/public/live";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ slug: string }> }) {
  const { slug } = await ctx.params;
  return guarded("/api/live/brand", async () => {
    if (!slugOk(slug)) return badRequest("slug");
    const { userId } = await auth();
    if (!userId) return unauthorized();
    const missing = dbMissing();
    if (missing) return missing;
    const u = await ensureUser();
    if (!u) return unauthorized();
    const ent = await getEntitlements(u.id);
    if (ent.plan === "free") return limitReached(0, 0, "free");
    const brand = await brandBySlug(slug);
    if (!brand) return notFoundJson();
    return privateJson({ fresh: await freshBrandRows(brand.id), plan: ent.plan });
  });
}
