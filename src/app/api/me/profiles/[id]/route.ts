import { and, eq } from "drizzle-orm";
import { ensureUser, sessionUser, unauthorized } from "@/lib/auth";
import { db, schema } from "@/lib/db";
import { badRequest, json, notFound, readJson, serverError, zodDetail } from "@/lib/alerts/http";
import { toProfileView } from "@/lib/alerts/member";
import { ProfilePatch, bandOf } from "@/lib/alerts/outlets";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const pr = schema.profiles;
type Ctx = { params: Promise<{ id: string }> };

/** Edit an outlet. Any subset of the fields; the band follows the audience number. */
export async function PATCH(req: Request, ctx: Ctx) {
  const u = await ensureUser();
  if (!u) return unauthorized();
  const { id } = await ctx.params;
  const parsed = ProfilePatch.safeParse(await readJson(req, 8_000));
  if (!parsed.success) return badRequest(zodDetail(parsed.error));
  try {
    const d = db();
    const [cur] = await d.select().from(pr).where(and(eq(pr.id, id), eq(pr.userId, u.id))).limit(1);
    if (!cur) return notFound();
    const p = parsed.data;
    const audience = p.audience !== undefined ? p.audience : cur.audience;
    const band = p.audience !== undefined || p.audienceBand !== undefined ? bandOf({ audience, audienceBand: p.audienceBand ?? cur.audienceBand }) : cur.audienceBand;
    const [row] = await d
      .update(pr)
      .set({
        ...(p.platform ? { platform: p.platform } : {}),
        ...(p.url !== undefined ? { url: p.url ?? null } : {}),
        ...(p.name !== undefined ? { name: p.name || null } : {}),
        ...(p.categories ? { categories: [...new Set(p.categories)] } : {}),
        audience: audience ?? null,
        audienceBand: band,
      })
      .where(and(eq(pr.id, id), eq(pr.userId, u.id)))
      .returning();
    return json({ ok: true, profile: toProfileView(row) });
  } catch (e) {
    return serverError("api/me/profiles PATCH", e);
  }
}

export async function DELETE(_req: Request, ctx: Ctx) {
  const u = await sessionUser();
  if (!u) return unauthorized();
  const { id } = await ctx.params;
  try {
    const r = await db().delete(pr).where(and(eq(pr.id, id), eq(pr.userId, u.id))).returning({ id: pr.id });
    if (r.length === 0) return notFound();
    return json({ ok: true });
  } catch (e) {
    return serverError("api/me/profiles DELETE", e);
  }
}
