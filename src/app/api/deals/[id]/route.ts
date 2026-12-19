import { and, eq } from "drizzle-orm";
import { ensureUser, sessionUser, unauthorized } from "@/lib/auth";
import { db, schema } from "@/lib/db";
import { DealPatch, stageStamps } from "@/lib/alerts/dealInput";
import { badRequest, json, notFound, readJson, serverError, zodDetail } from "@/lib/alerts/http";
import { toDealView } from "@/lib/alerts/member";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const dl = schema.deals;
type Ctx = { params: Promise<{ id: string }> };

/** Edit a deal: stage (moves the contacted / closed dates), amount, deliverable, notes… */
export async function PATCH(req: Request, ctx: Ctx) {
  const u = await ensureUser();
  if (!u) return unauthorized();
  const { id } = await ctx.params;
  const parsed = DealPatch.safeParse(await readJson(req, 8_000));
  if (!parsed.success) return badRequest(zodDetail(parsed.error));
  try {
    const d = db();
    const [cur] = await d.select().from(dl).where(and(eq(dl.id, id), eq(dl.userId, u.id))).limit(1);
    if (!cur) return notFound();
    const now = new Date();
    const p = parsed.data;
    const stamps = p.stage && p.stage !== cur.stage ? stageStamps(cur, p.stage, now) : {};
    const [row] = await d
      .update(dl)
      .set({ ...p, ...stamps, updatedAt: now })
      .where(and(eq(dl.id, id), eq(dl.userId, u.id)))
      .returning();
    let slug: string | null = null;
    if (row.brandId != null) {
      const [br] = await d.select({ slug: schema.brands.slug, hidden: schema.brands.hidden }).from(schema.brands).where(eq(schema.brands.id, row.brandId)).limit(1);
      slug = br && !br.hidden ? br.slug : null;
    }
    return json({ ok: true, deal: toDealView(row, slug) });
  } catch (e) {
    return serverError("api/deals PATCH", e);
  }
}

export async function DELETE(_req: Request, ctx: Ctx) {
  const u = await sessionUser();
  if (!u) return unauthorized();
  const { id } = await ctx.params;
  try {
    const r = await db().delete(dl).where(and(eq(dl.id, id), eq(dl.userId, u.id))).returning({ id: dl.id });
    if (r.length === 0) return notFound();
    return json({ ok: true });
  } catch (e) {
    return serverError("api/deals DELETE", e);
  }
}
