/**
 * GET /api/brand/[slug]/history?offset= → { rows: SponsorshipRow[], remainingViews: number | null, more }
 * (docs/contracts.md). Visitors → 401. Free: 10 distinct brands a month — the first view of a brand in a month
 * uses one, repeat views of it that month (and further pages) are free; over the limit → 402. Paid: unlimited,
 * history depth from the plan. Only the site's own fetch may call it (403 otherwise): a GET that spends quota must
 * not be triggerable by a link or redirect on another site (the session cookie is SameSite=Lax).
 */
import { auth } from "@clerk/nextjs/server";
import { ensureUser, unauthorized } from "@/lib/auth";
import { getEntitlements } from "@/lib/entitlements";
import { badRequest, dbMissing, forbidden, guarded, limitReached, notFoundJson, privateJson, sameOriginFetch, slugOk } from "@/lib/public/api";
import { brandBySlug, brandHistory, meterProfileView } from "@/lib/public/live";

export const dynamic = "force-dynamic";

const MAX_OFFSET = 5_000;

export async function GET(req: Request, ctx: { params: Promise<{ slug: string }> }) {
  const { slug } = await ctx.params;
  return guarded("/api/brand/history", async () => {
    if (!slugOk(slug)) return badRequest("slug");
    const raw = new URL(req.url).searchParams.get("offset") ?? "0";
    const offset = Number.parseInt(raw, 10);
    if (!/^\d{1,5}$/.test(raw) || !Number.isFinite(offset) || offset > MAX_OFFSET) return badRequest("offset");
    if (!sameOriginFetch(req)) return forbidden("same-origin fetch only");
    const { userId } = await auth();
    if (!userId) return unauthorized();
    const missing = dbMissing();
    if (missing) return missing;
    const u = await ensureUser();
    if (!u) return unauthorized();
    const ent = await getEntitlements(u.id);
    const brand = await brandBySlug(slug);
    if (!brand) return notFoundJson();
    const limit = ent.info.limits.profileViewsPerMonth;
    let remainingViews: number | null = null;
    if (Number.isFinite(limit)) {
      const view = await meterProfileView(u.id, brand.id, limit);
      if (!view.ok) return limitReached(limit, view.used, ent.plan);
      remainingViews = view.remaining;
    }
    const { rows, more } = await brandHistory(brand.id, offset, ent.info.limits.historyDays);
    return privateJson({ rows, remainingViews, more, historyDays: ent.info.limits.historyDays });
  });
}
