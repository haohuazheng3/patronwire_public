/**
 * GET /api/brand/[slug]/contact → { partnerUrl, contactEmail } (the API contract). Scout and up; Free → 402,
 * visitors → 401. contactEmail is only ever a public role address from the brand's own site (partnerships@…),
 * never a person's email (internal notes rule 6); it is not in any public page's HTML.
 */
import { auth } from "@clerk/nextjs/server";
import { ensureUser, unauthorized } from "@/lib/auth";
import { getEntitlements } from "@/lib/entitlements";
import { badRequest, dbMissing, guarded, limitReached, notFoundJson, privateJson, slugOk } from "@/lib/public/api";
import { brandBySlug } from "@/lib/public/live";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ slug: string }> }) {
  const { slug } = await ctx.params;
  return guarded("/api/brand/contact", async () => {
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
    return privateJson({ partnerUrl: brand.partnerUrl, contactEmail: brand.contactEmail });
  });
}
