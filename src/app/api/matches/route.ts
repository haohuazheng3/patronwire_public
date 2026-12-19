import { and, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import { sessionUser, unauthorized } from "@/lib/auth";
import { db, schema } from "@/lib/db";
import { getEntitlements } from "@/lib/entitlements";
import { EVENT_KINDS } from "@/lib/intel/taxonomy";
import { badRequest, json, readJson, serverError, zodDetail } from "@/lib/alerts/http";
import { loadInbox } from "@/lib/alerts/member";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const m = schema.matches;
const KIND_IDS = EVENT_KINDS.map((k) => k.id) as [string, ...string[]];

const Query = z.object({
  filter: z.enum(["all", "unseen", "saved", "dismissed"]).default("all"),
  cursor: z.coerce.number().int().positive().optional(),
  kind: z.enum(KIND_IDS).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

/** The inbox, newest first: ?filter=all|unseen|saved|dismissed&kind=&cursor=<id of the last item>. */
export async function GET(req: Request) {
  const u = await sessionUser();
  if (!u) return unauthorized();
  const sp = new URL(req.url).searchParams;
  const parsed = Query.safeParse({ filter: sp.get("filter") ?? undefined, cursor: sp.get("cursor") ?? undefined, kind: sp.get("kind") || undefined, limit: sp.get("limit") ?? undefined });
  if (!parsed.success) return badRequest(zodDetail(parsed.error));
  try {
    const ent = await getEntitlements(u.id);
    return json(await loadInbox(u.id, ent, parsed.data));
  } catch (e) {
    return serverError("api/matches GET", e);
  }
}

const Patch = z.object({
  ids: z.array(z.number().int().positive()).min(1).max(200),
  /** seen / unseen, save / unsave, dismiss / restore. */
  action: z.enum(["seen", "unseen", "save", "unsave", "dismiss", "restore"]),
});

/** Change the state of some of the member's matches. "seen" with ids [] is not allowed: use "all_seen" below. */
export async function PATCH(req: Request) {
  const u = await sessionUser();
  if (!u) return unauthorized();
  const body = await readJson(req, 8_000);
  try {
    const now = new Date();
    if (body && typeof body === "object" && (body as { action?: unknown }).action === "all_seen") {
      const r = await db().update(m).set({ seenAt: now }).where(and(eq(m.userId, u.id), isNull(m.seenAt))).returning({ id: m.id });
      return json({ ok: true, updated: r.length });
    }
    const parsed = Patch.safeParse(body);
    if (!parsed.success) return badRequest(zodDetail(parsed.error));
    const { ids, action } = parsed.data;
    const set =
      action === "seen" ? { seenAt: now } :
      action === "unseen" ? { seenAt: null } :
      action === "save" ? { savedAt: now, seenAt: now } :
      action === "unsave" ? { savedAt: null } :
      action === "dismiss" ? { dismissedAt: now, seenAt: now } :
      { dismissedAt: null };
    const r = await db().update(m).set(set).where(and(eq(m.userId, u.id), inArray(m.id, ids))).returning({ id: m.id });
    return json({ ok: true, updated: r.length });
  } catch (e) {
    return serverError("api/matches PATCH", e);
  }
}
