import { and, asc, count, eq } from "drizzle-orm";
import { z } from "zod";
import { ensureUser, unauthorized } from "@/lib/auth";
import { db, schema } from "@/lib/db";
import { getEntitlements } from "@/lib/entitlements";
import { PLANS } from "@/lib/plans";
import { rateLimit } from "@/lib/rate-limit";
import { badRequest, json, newId, readJson, serverError, tooMany, zodDetail } from "@/lib/alerts/http";
import { ruleWebhookView, toProfileView } from "@/lib/alerts/member";
import { ProfileInput, bandOf, starterRule } from "@/lib/alerts/outlets";
import { readFilters } from "@/lib/alerts/rules";
import { isValidTimeZone } from "@/lib/alerts/time";
import type { RuleView } from "@/lib/alerts/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.union([
  z.object({ skip: z.literal(true), timezone: z.string().max(64).optional() }),
  ProfileInput.extend({
    categories: ProfileInput.shape.categories.refine((a) => a.length >= 1, "pick at least one niche"),
    timezone: z.string().max(64).optional(),
  }),
]);

/**
 * Onboarding, step 1–2 → one call: the member's niches, main platform and audience size become their first outlet
 * and the starter rule "Brands paying creators like you" (within the plan's limits; nothing is created twice).
 * `{skip:true}` only marks onboarding done. Either way the browser's time zone is stored when the member has none.
 */
export async function POST(req: Request) {
  const u = await ensureUser();
  if (!u) return unauthorized();
  if (!(await rateLimit(`onboard:${u.id}`, 20, 3_600_000))) return tooMany();
  const parsed = Body.safeParse(await readJson(req, 8_000));
  if (!parsed.success) return badRequest(zodDetail(parsed.error));
  const b = parsed.data;
  try {
    const d = db();
    const now = new Date();
    const tz = b.timezone && isValidTimeZone(b.timezone) ? b.timezone : null;
    if ("skip" in b) {
      await d.update(schema.users).set({ onboardedAt: now, ...(tz ? { timezone: tz } : {}) }).where(eq(schema.users.id, u.id));
      return json({ ok: true, profile: null, rule: null });
    }
    const ent = await getEntitlements(u.id);
    const limits = PLANS[ent.plan].limits;
    const band = bandOf(b);

    // Outlet: the first one is updated in place when it exists (running onboarding again via ?setup=1).
    const [first] = await d.select().from(schema.profiles).where(eq(schema.profiles.userId, u.id)).orderBy(asc(schema.profiles.createdAt)).limit(1);
    const fields = { platform: b.platform, url: b.url ?? null, name: b.name || null, audience: b.audience ?? null, audienceBand: band, categories: [...new Set(b.categories)] };
    let profileRow: typeof schema.profiles.$inferSelect | null = null;
    if (first) {
      [profileRow] = await d.update(schema.profiles).set(fields).where(eq(schema.profiles.id, first.id)).returning();
    } else if (limits.outlets > 0) {
      [profileRow] = await d.insert(schema.profiles).values({ id: newId("pf"), userId: u.id, ...fields }).returning();
    }

    // Starter rule: once; skipped when the plan's rule slots are full.
    const starter = starterRule({ plan: ent.plan, categories: fields.categories, platform: b.platform, band });
    let rule: RuleView | null = null;
    const r = schema.alertRules;
    const [existing] = await d.select().from(r).where(and(eq(r.userId, u.id), eq(r.name, starter.name), eq(r.active, true))).limit(1);
    if (existing) {
      const [row] = await d.update(r).set({ filters: { ...starter.filters }, cadence: starter.cadence, paused: false, updatedAt: now }).where(eq(r.id, existing.id)).returning();
      rule = { id: row.id, name: row.name, filters: readFilters(row.filters), cadence: starter.cadence, paused: false, effective: true, lastMatchedAt: row.lastMatchedAt?.toISOString() ?? null, createdAt: row.createdAt.toISOString(), webhook: ruleWebhookView(row, ent.plan, null) };
    } else {
      const [{ n }] = await d.select({ n: count() }).from(r).where(and(eq(r.userId, u.id), eq(r.active, true)));
      if (Number(n) < limits.rules) {
        const [row] = await d.insert(r).values({ id: newId("rl"), userId: u.id, name: starter.name, filters: { ...starter.filters }, cadence: starter.cadence, createdAt: now, updatedAt: now }).returning();
        rule = { id: row.id, name: row.name, filters: readFilters(row.filters), cadence: starter.cadence, paused: false, effective: true, lastMatchedAt: null, createdAt: row.createdAt.toISOString(), webhook: null };
      }
    }
    await d.update(schema.users).set({ onboardedAt: now, ...(tz ? { timezone: tz } : {}) }).where(eq(schema.users.id, u.id));
    return json({ ok: true, profile: profileRow ? toProfileView(profileRow) : null, rule });
  } catch (e) {
    return serverError("api/me/onboard", e);
  }
}
