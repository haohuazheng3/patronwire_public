/**
 * Counting a CSV export against the month's allowance (lib/plans.ts exportsPerMonth, counter "exports:<yyyy-mm>" in
 * usage_counters through lib/entitlements.ts consumeUsage).
 *
 * The same list downloaded again on the same UTC day is free: the first download writes a marker row (rate_limits,
 * key exp:<user>:<list>:<yyyy-mm-dd>, gone the next day with the other expired rows) and only then takes one export.
 * If the allowance is spent the marker is removed again, so the list counts on the day it can actually be downloaded.
 * This is the profile-view meter's shape (lib/public/live.ts meterProfileView), for the same reason: a double click or
 * a retried download must not cost two.
 */
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { consumeUsage, getUsage } from "@/lib/entitlements";
import { exportMarkerKey, type ExportList } from "./exportCsv";

export type ExportOutcome = { ok: true; used: number } | { ok: false; used: number };

export async function meterExport(userId: string, list: ExportList, limit: number, now = new Date()): Promise<ExportOutcome> {
  const key = exportMarkerKey(userId, list, now);
  const resetAt = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
  const rl = schema.rateLimits;
  const inserted = await db().insert(rl).values({ key, count: 1, resetAt }).onConflictDoNothing({ target: rl.key }).returning({ key: rl.key });
  if (inserted.length > 0 && !(await consumeUsage(userId, "exports", limit))) {
    await db().delete(rl).where(eq(rl.key, key));
    return { ok: false, used: await getUsage(userId, "exports") };
  }
  return { ok: true, used: await getUsage(userId, "exports") };
}
