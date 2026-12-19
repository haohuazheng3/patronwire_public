/**
 * Loads what standing.ts re-checks before a match goes out: each member's active, unpaused rules and follows, and the
 * brand / parent brand / creator of the events. Server only (cron).
 */
import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { EventTargets, UserSources } from "./standing";

const { alertRules: r, follows: f, intelEvents: e } = schema;

export async function loadUserSources(userIds: string[], withFollows: Set<string>): Promise<Map<string, UserSources>> {
  const out = new Map<string, UserSources>();
  const ids = [...new Set(userIds)];
  for (const id of ids) out.set(id, { rules: [], follows: [] });
  const d = db();
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    const fChunk = chunk.filter((id) => withFollows.has(id));
    const [rules, follows] = await Promise.all([
      d.select({ id: r.id, userId: r.userId, cadence: r.cadence, createdAt: r.createdAt }).from(r).where(and(inArray(r.userId, chunk), eq(r.active, true), eq(r.paused, false))),
      fChunk.length
        ? d.select({ userId: f.userId, targetType: f.targetType, targetId: f.targetId, createdAt: f.createdAt }).from(f).where(inArray(f.userId, fChunk))
        : Promise.resolve([] as { userId: string; targetType: string; targetId: number; createdAt: Date }[]),
    ]);
    for (const x of rules) out.get(x.userId)?.rules.push({ id: x.id, cadence: x.cadence, createdAt: x.createdAt });
    for (const x of follows) out.get(x.userId)?.follows.push({ targetType: x.targetType, targetId: x.targetId, createdAt: x.createdAt });
  }
  return out;
}

export async function loadEventTargets(eventIds: number[]): Promise<Map<number, EventTargets>> {
  const out = new Map<number, EventTargets>();
  const ids = [...new Set(eventIds)].filter((n) => Number.isInteger(n) && n > 0);
  for (let i = 0; i < ids.length; i += 1000) {
    const rows = await db()
      .select({ id: e.id, brandId: e.brandId, parentBrandId: e.parentBrandId, creatorId: e.creatorId })
      .from(e)
      .where(inArray(e.id, ids.slice(i, i + 1000)));
    for (const x of rows) out.set(x.id, { brandId: x.brandId, parentBrandId: x.parentBrandId, creatorId: x.creatorId });
  }
  return out;
}
