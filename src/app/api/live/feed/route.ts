/**
 * GET /api/live/feed?cursor= → { items: SponsorshipRow[], plan, nextCursor } (docs/contracts.md).
 * Paid members only: the feed without the 7-day public delay. Free members and visitors get 402 (the contract
 * names both); visitors are answered from the Clerk session alone, without touching the database.
 */
import { auth } from "@clerk/nextjs/server";
import { ensureUser } from "@/lib/auth";
import { getEntitlements } from "@/lib/entitlements";
import { badRequest, dbMissing, guarded, limitReached, privateJson } from "@/lib/public/api";
import { decodeCursor, liveFeed } from "@/lib/public/live";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  return guarded("/api/live/feed", async () => {
    const { userId } = await auth();
    if (!userId) return limitReached(0, 0, "free", { signedIn: false });
    const missing = dbMissing();
    if (missing) return missing;
    const u = await ensureUser();
    if (!u) return limitReached(0, 0, "free", { signedIn: false });
    const ent = await getEntitlements(u.id);
    if (ent.plan === "free") return limitReached(0, 0, "free");
    const cursor = new URL(req.url).searchParams.get("cursor");
    if (cursor && !decodeCursor(cursor)) return badRequest("cursor");
    const { items, nextCursor } = await liveFeed(cursor, ent.info.limits.historyDays);
    return privateJson({ items, plan: ent.plan, nextCursor });
  });
}
