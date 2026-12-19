import { and, count, eq } from "drizzle-orm";
import { ensureUser, sessionUser, unauthorized } from "@/lib/auth";
import { db, schema } from "@/lib/db";
import { getEntitlements } from "@/lib/entitlements";
import { PLANS } from "@/lib/plans";
import { rateLimit } from "@/lib/rate-limit";
import { DealCreate, dealIdForMatch, stageStamps } from "@/lib/alerts/dealInput";
import { badRequest, json, limitReached, newId, notFound, readJson, serverError, tooMany, zodDetail } from "@/lib/alerts/http";
import { loadDeals, toDealView } from "@/lib/alerts/member";
import { lockedForPlan } from "@/lib/alerts/policy";
import { finiteOrNull } from "@/lib/alerts/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const dl = schema.deals;

export async function GET() {
  const u = await sessionUser();
  if (!u) return unauthorized();
  try {
    const [ent, deals] = await Promise.all([getEntitlements(u.id), loadDeals(u.id)]);
    return json({ deals, used: deals.length, limit: finiteOrNull(PLANS[ent.plan].limits.deals), plan: ent.plan });
  } catch (e) {
    return serverError("api/deals GET", e);
  }
}

/**
 * Add a deal (plan.deals limit → 402). With `matchId` (Pitch this brand), the brand, platform and evidence link come
 * from that match of the member's; a second pitch from the same match returns the existing deal. That holds for two
 * pitches at once too (a double tap on a slow network): a pitched deal's id is derived from the match (dealIdForMatch),
 * so the second insert conflicts on the primary key instead of adding a duplicate.
 */
export async function POST(req: Request) {
  const u = await ensureUser();
  if (!u) return unauthorized();
  if (!(await rateLimit(`deals:${u.id}`, 120, 3_600_000))) return tooMany();
  const parsed = DealCreate.safeParse(await readJson(req, 8_000));
  if (!parsed.success) return badRequest(zodDetail(parsed.error));
  const b = parsed.data;
  try {
    const d = db();
    let brandId: number | null = null;
    let brandName = b.brandName;
    let brandSlug: string | null = null;
    let platform = b.platform ?? null;
    let contactUrl = b.contactUrl ?? null;
    if (b.matchId) {
      const [existing] = await d.select().from(dl).where(and(eq(dl.userId, u.id), eq(dl.matchId, b.matchId))).limit(1);
      if (existing) return json({ ok: true, deal: toDealView(existing), existing: true });
      const [mm] = await d
        .select({
          brandId: schema.intelEvents.brandId, platform: schema.intelEvents.platform, brandName: schema.brands.name, slug: schema.brands.slug, hidden: schema.brands.hidden,
          mode: schema.matches.mode, createdAt: schema.matches.createdAt,
        })
        .from(schema.matches)
        .innerJoin(schema.intelEvents, eq(schema.intelEvents.id, schema.matches.eventId))
        .innerJoin(schema.brands, eq(schema.brands.id, schema.intelEvents.brandId))
        .where(and(eq(schema.matches.id, b.matchId), eq(schema.matches.userId, u.id)))
        .limit(1);
      if (!mm) return notFound();
      // A match still inside the free plan's feed delay does not reveal its brand here either.
      if (lockedForPlan((await getEntitlements(u.id)).plan, mm, new Date()).locked) return json({ error: "locked", detail: "This match unlocks later on the Free plan." }, 403);
      if (!mm.hidden) {
        brandId = mm.brandId;
        brandName = mm.brandName;
        brandSlug = mm.slug;
      }
      platform = platform ?? mm.platform ?? null;
    } else if (b.brandSlug) {
      const [br] = await d.select({ id: schema.brands.id, name: schema.brands.name, slug: schema.brands.slug }).from(schema.brands).where(and(eq(schema.brands.slug, b.brandSlug), eq(schema.brands.hidden, false))).limit(1);
      if (br) {
        brandId = br.id;
        brandName = br.name;
        brandSlug = br.slug;
      }
    }
    const [ent, [used]] = await Promise.all([getEntitlements(u.id), d.select({ n: count() }).from(dl).where(eq(dl.userId, u.id))]);
    const limit = PLANS[ent.plan].limits.deals;
    const n = Number(used?.n ?? 0);
    if (n >= limit) return limitReached(limit, n, ent.plan);
    const now = new Date();
    const stage = b.stage ?? "to_contact";
    const stamps = stageStamps(null, stage, now);
    contactUrl = contactUrl ?? null;
    const id = b.matchId ? dealIdForMatch(b.matchId) : newId("dl");
    const [row] = await d
      .insert(dl)
      .values({
        id, userId: u.id, brandId, brandName, stage, amountCents: b.amountCents ?? null, currency: b.currency ?? "USD",
        deliverable: b.deliverable ?? null, platform, contactUrl, notes: b.notes ?? null, matchId: b.matchId ?? null,
        ...stamps, createdAt: now, updatedAt: now,
      })
      .onConflictDoNothing({ target: dl.id })
      .returning();
    if (!row) {
      // The same pitch landed a moment earlier.
      const [existing] = await d.select().from(dl).where(and(eq(dl.id, id), eq(dl.userId, u.id))).limit(1);
      if (!existing) return serverError("api/deals POST", new Error("deal id conflict"));
      return json({ ok: true, deal: toDealView(existing, brandSlug), existing: true });
    }
    return json({ ok: true, deal: toDealView(row, brandSlug), used: n + 1, limit: finiteOrNull(limit) });
  } catch (e) {
    return serverError("api/deals POST", e);
  }
}
