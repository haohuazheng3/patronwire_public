import { and, count, eq } from "drizzle-orm";
import { z } from "zod";
import { ensureUser, sessionUser, unauthorized } from "@/lib/auth";
import { db, schema } from "@/lib/db";
import { getEntitlements } from "@/lib/entitlements";
import { PLANS, type PlanId } from "@/lib/plans";
import { rateLimit } from "@/lib/rate-limit";
import { badRequest, json, limitReached, notFound, readJson, serverError, tooMany, zodDetail } from "@/lib/alerts/http";
import { loadFollows } from "@/lib/alerts/member";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const f = schema.follows;
const Slug = z.string().trim().min(1).max(160).regex(/^[a-z0-9][a-z0-9-]*$/i, "invalid slug");
const Target = z.object({
  targetType: z.enum(["brand", "creator"]),
  slug: Slug,
  /** Accepted for the contract; follows have no cadence of their own yet and alert as fast as the plan allows. */
  cadence: z.enum(["instant", "daily", "weekly"]).optional(),
});

type TargetType = "brand" | "creator";

/** The id behind a public slug. Hidden brands / creators cannot be followed, but can be unfollowed (includeHidden). */
async function resolve(targetType: TargetType, slug: string, includeHidden = false): Promise<number | null> {
  const d = db();
  if (targetType === "brand") {
    const t = schema.brands;
    const [row] = await d.select({ id: t.id }).from(t).where(includeHidden ? eq(t.slug, slug) : and(eq(t.slug, slug), eq(t.hidden, false))).limit(1);
    return row?.id ?? null;
  }
  const t = schema.creators;
  const [row] = await d.select({ id: t.id }).from(t).where(includeHidden ? eq(t.slug, slug) : and(eq(t.slug, slug), eq(t.hidden, false))).limit(1);
  return row?.id ?? null;
}

async function usedOf(userId: string, targetType: TargetType): Promise<number> {
  const [row] = await db().select({ n: count() }).from(f).where(and(eq(f.userId, userId), eq(f.targetType, targetType)));
  return Number(row?.n ?? 0);
}

const limitOf = (plan: PlanId, targetType: TargetType) => (targetType === "brand" ? PLANS[plan].limits.brandFollows : PLANS[plan].limits.creatorFollows);

/**
 * `?targetType=brand&slug=x` → {following} (signed out: {following:false, signedIn:false}, no database).
 * No query (signed in) → the member's follows with used / limit per type, for the dashboard.
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const u = await sessionUser();
  const t = url.searchParams.get("targetType");
  const slug = url.searchParams.get("slug");
  if (t || slug) {
    if (!u) return json({ following: false, signedIn: false });
    const parsed = Target.safeParse({ targetType: t, slug });
    if (!parsed.success) return badRequest(zodDetail(parsed.error));
    try {
      const id = await resolve(parsed.data.targetType, parsed.data.slug);
      if (id == null) return json({ following: false });
      const [row] = await db().select({ id: f.targetId }).from(f).where(and(eq(f.userId, u.id), eq(f.targetType, parsed.data.targetType), eq(f.targetId, id))).limit(1);
      return json({ following: Boolean(row) });
    } catch (e) {
      return serverError("api/follows GET", e);
    }
  }
  if (!u) return unauthorized();
  try {
    const ent = await getEntitlements(u.id);
    const follows = await loadFollows(u.id, ent);
    const [brand, creator] = await Promise.all([usedOf(u.id, "brand"), usedOf(u.id, "creator")]);
    return json({ follows, used: { brand, creator }, limit: { brand: limitOf(ent.plan, "brand"), creator: limitOf(ent.plan, "creator") }, plan: ent.plan });
  } catch (e) {
    return serverError("api/follows GET", e);
  }
}

/** Follow. 200 {ok, following:true, used, limit}; 402 {error:"limit"} past the plan's limit; 404 unknown slug. */
export async function POST(req: Request) {
  const u = await ensureUser();
  if (!u) return unauthorized();
  if (!(await rateLimit(`follows:${u.id}`, 120, 3_600_000))) return tooMany();
  const parsed = Target.safeParse(await readJson(req, 2_000));
  if (!parsed.success) return badRequest(zodDetail(parsed.error));
  const { targetType, slug } = parsed.data;
  try {
    const id = await resolve(targetType, slug);
    if (id == null) return notFound();
    const ent = await getEntitlements(u.id);
    const limit = limitOf(ent.plan, targetType);
    const d = db();
    const [already] = await d.select({ id: f.targetId }).from(f).where(and(eq(f.userId, u.id), eq(f.targetType, targetType), eq(f.targetId, id))).limit(1);
    let used = await usedOf(u.id, targetType);
    if (!already) {
      if (used >= limit) return limitReached(limit, used, ent.plan);
      const ins = await d.insert(f).values({ userId: u.id, targetType, targetId: id }).onConflictDoNothing().returning({ id: f.targetId });
      used += ins.length;
    }
    return json({ ok: true, following: true, used, limit });
  } catch (e) {
    return serverError("api/follows POST", e);
  }
}

/** Unfollow. 200 {ok, following:false, used, limit}. Unknown slugs answer the same (nothing to remove). */
export async function DELETE(req: Request) {
  const u = await sessionUser();
  if (!u) return unauthorized();
  const parsed = Target.safeParse(await readJson(req, 2_000));
  if (!parsed.success) return badRequest(zodDetail(parsed.error));
  const { targetType, slug } = parsed.data;
  try {
    const id = await resolve(targetType, slug, true);
    if (id != null) await db().delete(f).where(and(eq(f.userId, u.id), eq(f.targetType, targetType), eq(f.targetId, id)));
    const ent = await getEntitlements(u.id);
    return json({ ok: true, following: false, used: await usedOf(u.id, targetType), limit: limitOf(ent.plan, targetType) });
  } catch (e) {
    return serverError("api/follows DELETE", e);
  }
}
