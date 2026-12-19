/**
 * Matches retention (Neon has 1 GB; matches grow with members × events). Once a day, from the hourly alert cycle
 * (lib/alerts/run.ts — no cron of its own), matches that are settled (not pending or mid-send), not saved by the
 * member, and older than MATCH_RETENTION_DAYS are deleted in bounded batches, so one pass never holds locks for long.
 * Saved matches are kept for good (lib/intel/retention.ts separately removes matches dismissed over 180 days ago).
 * Nothing references matches by foreign key (notifications and deals keep only the id). Server only (cron).
 */
import { eq, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";

const { appState } = schema;

export const MATCH_RETENTION_DAYS = 180;
const PRUNE_KEY = "alerts.pruned";
/** A day, less some slack: the hourly cycle that comes round after this runs it. */
export const PRUNE_EVERY_MS = 20 * 3_600_000;
const BATCH = 20_000;
const MAX_BATCHES = 5;

/** Pure: is a prune due, given when the last one ran (ms, null = never)? */
export function pruneDue(lastAt: number | null, now: number): boolean {
  return lastAt == null || !Number.isFinite(lastAt) || now - lastAt >= PRUNE_EVERY_MS || lastAt > now + PRUNE_EVERY_MS;
}

/** Deletes old settled matches when a prune is due. Null when it was not due. */
export async function pruneOldMatches(opts: { deadline: number; now?: Date }): Promise<{ deleted: number } | null> {
  const now = opts.now ?? new Date();
  const d = db();
  const [row] = await d.select({ value: appState.value }).from(appState).where(eq(appState.key, PRUNE_KEY)).limit(1);
  const v = row?.value as { at?: unknown } | undefined;
  if (!pruneDue(v && typeof v.at === "number" ? v.at : null, now.getTime())) return null;
  let deleted = 0;
  for (let i = 0; i < MAX_BATCHES; i++) {
    if (Date.now() > opts.deadline) break;
    const res = await d.execute(
      sql`delete from matches where ctid in (select ctid from matches where state not in ('pending', 'sending') and saved_at is null and created_at < now() - ${sql.raw(`interval '${MATCH_RETENTION_DAYS} days'`)} limit ${sql.raw(String(BATCH))})`,
    );
    const n = (res as { rowCount?: number | null }).rowCount ?? 0;
    deleted += n;
    if (n < BATCH) break;
  }
  const value = { at: now.getTime(), deleted };
  await d.insert(appState).values({ key: PRUNE_KEY, value, updatedAt: now }).onConflictDoUpdate({ target: appState.key, set: { value, updatedAt: now } });
  return { deleted };
}
