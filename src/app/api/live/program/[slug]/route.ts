/**
 * GET /api/live/program/[slug] → { changes: TermChange[], plan } — the program's term change history, newest
 * first (Pro and up). Visitors → 401, Free/Scout → 402 in the shared shape. Only public term fields are returned.
 */
import { auth } from "@clerk/nextjs/server";
import { ensureUser, unauthorized } from "@/lib/auth";
import { getEntitlements } from "@/lib/entitlements";
import { planRank } from "@/lib/plans";
import { badRequest, dbMissing, guarded, limitReached, notFoundJson, privateJson, slugOk } from "@/lib/public/api";
import { programChangeLog } from "@/lib/public/live";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ slug: string }> }) {
  const { slug } = await ctx.params;
  return guarded("/api/live/program", async () => {
    if (!slugOk(slug)) return badRequest("slug");
    const { userId } = await auth();
    if (!userId) return unauthorized();
    const missing = dbMissing();
    if (missing) return missing;
    const u = await ensureUser();
    if (!u) return unauthorized();
    const ent = await getEntitlements(u.id);
    if (planRank(ent.plan) < planRank("pro")) return limitReached(0, 0, ent.plan, { need: "pro" });
    const changes = await programChangeLog(slug);
    if (!changes) return notFoundJson();
    return privateJson({ changes, plan: ent.plan });
  });
}
