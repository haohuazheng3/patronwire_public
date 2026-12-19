import { count, eq } from "drizzle-orm";
import { ensureUser, sessionUser, unauthorized } from "@/lib/auth";
import { db, schema } from "@/lib/db";
import { getEntitlements } from "@/lib/entitlements";
import { PLANS } from "@/lib/plans";
import { rateLimit } from "@/lib/rate-limit";
import { badRequest, json, limitReached, newId, readJson, serverError, tooMany, zodDetail } from "@/lib/alerts/http";
import { loadProfiles, toProfileView } from "@/lib/alerts/member";
import { ProfileInput, bandOf } from "@/lib/alerts/outlets";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const pr = schema.profiles;

export async function GET() {
  const u = await sessionUser();
  if (!u) return unauthorized();
  try {
    return json({ profiles: await loadProfiles(u.id) });
  } catch (e) {
    return serverError("api/me/profiles GET", e);
  }
}

/** Add an outlet (plan.outlets limit → 402). */
export async function POST(req: Request) {
  const u = await ensureUser();
  if (!u) return unauthorized();
  if (!(await rateLimit(`profiles:${u.id}`, 30, 3_600_000))) return tooMany();
  const parsed = ProfileInput.safeParse(await readJson(req, 8_000));
  if (!parsed.success) return badRequest(zodDetail(parsed.error));
  try {
    const d = db();
    const [ent, [used]] = await Promise.all([getEntitlements(u.id), d.select({ n: count() }).from(pr).where(eq(pr.userId, u.id))]);
    const limit = PLANS[ent.plan].limits.outlets;
    const n = Number(used?.n ?? 0);
    if (n >= limit) return limitReached(limit, n, ent.plan);
    const p = parsed.data;
    const [row] = await d
      .insert(pr)
      .values({ id: newId("pf"), userId: u.id, platform: p.platform, url: p.url ?? null, name: p.name || null, audience: p.audience ?? null, audienceBand: bandOf(p), categories: [...new Set(p.categories)] })
      .returning();
    return json({ ok: true, profile: toProfileView(row), used: n + 1, limit });
  } catch (e) {
    return serverError("api/me/profiles POST", e);
  }
}
