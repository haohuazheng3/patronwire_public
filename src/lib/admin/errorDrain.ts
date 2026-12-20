/**
 * Folds the buffered error files (lib/admin/errorBuffer.ts, ops/errors/pending/ in the object store) into
 * error_groups, then emails the owner about groups that are new or came back after being resolved
 * (lib/admin/errorAlerts.ts). Called by the hourly cycle, the daily cycle's retention stage and by admin pages that
 * show errors — never on public traffic.
 *
 * Bounded on every side: at most `maxFiles` files per call, at most `maxNewGroups` fingerprints that are not in the
 * database yet (the rest are counted in one overflow group per source, so a flood of distinct messages cannot fill
 * Neon's 1 GB), and it stops at the deadline. A file is deleted only after its groups are in the database: a failure
 * in between double-counts at worst, never loses a group.
 */
import { inArray, sql } from "drizzle-orm";
import { db, hasDatabase, schema } from "@/lib/db";
import type { ErrorSource } from "@/lib/errors";
import { deleteKey, getJson, listKeys } from "@/lib/readmodel/store";
import { OVERFLOW_ROUTE, PENDING_PREFIX, mergeGroup, overflowGroup, type BufferedGroup, type PendingFile } from "./errorBuffer";
import { alertNewErrors } from "./errorAlerts";

const SOURCES: ReadonlySet<string> = new Set<ErrorSource>(["server", "client", "edge", "cron", "worker"]);

/** An unreadable pending file older than this is dropped instead of retried forever. */
const STALE_MS = 7 * 86_400_000;

/** The flush time encoded in a pending key (errorBuffer.pendingKey), or null for any other name. */
export function keyTime(key: string): number | null {
  const m = key.slice(PENDING_PREFIX.length).match(/^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z-/);
  if (!m) return null;
  const t = Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`);
  return Number.isFinite(t) ? t : null;
}

export interface DrainStats {
  files: number;
  groups: number;
  newGroups: number;
  overflowed: number;
}

/** A group read back from the store, checked field by field (the file could be from an older build). */
export function cleanGroup(raw: unknown): BufferedGroup | null {
  if (!raw || typeof raw !== "object") return null;
  const g = raw as Record<string, unknown>;
  const at = (v: unknown) => (typeof v === "string" && Number.isFinite(Date.parse(v)) ? new Date(v).toISOString() : null);
  const firstSeenAt = at(g.firstSeenAt);
  const lastSeenAt = at(g.lastSeenAt);
  if (typeof g.fingerprint !== "string" || !/^[0-9a-f]{8,64}$/.test(g.fingerprint)) return null;
  if (typeof g.source !== "string" || !SOURCES.has(g.source)) return null;
  if (typeof g.message !== "string" || !g.message || !firstSeenAt || !lastSeenAt) return null;
  const count = Math.min(1_000_000, Math.max(1, Math.floor(Number(g.count) || 1)));
  return {
    fingerprint: g.fingerprint,
    source: g.source as ErrorSource,
    severity: g.severity === "warn" ? "warn" : "error",
    route: typeof g.route === "string" ? g.route.slice(0, 300) : null,
    message: g.message.slice(0, 1000),
    sample: g.sample && typeof g.sample === "object" && !Array.isArray(g.sample) ? (g.sample as Record<string, unknown>) : null,
    count,
    firstSeenAt,
    lastSeenAt,
  };
}

/** Merges groups by fingerprint. */
export function mergeAll(into: Map<string, BufferedGroup>, groups: BufferedGroup[]): void {
  for (const g of groups) {
    const cur = into.get(g.fingerprint);
    into.set(g.fingerprint, cur ? mergeGroup(cur, g) : g);
  }
}

/**
 * Keeps every group already in the database plus at most `maxNew` new ones (the most frequent first); the other new
 * ones are counted in their source's overflow group. Overflow groups themselves are always kept.
 */
export function capNewGroups(groups: BufferedGroup[], existing: ReadonlySet<string>, maxNew: number): { keep: BufferedGroup[]; overflowed: number; newGroups: number } {
  const known: BufferedGroup[] = [];
  const fresh: BufferedGroup[] = [];
  const overflow = new Map<string, BufferedGroup>();
  for (const g of groups) {
    if (g.route === OVERFLOW_ROUTE) {
      const cur = overflow.get(g.source);
      overflow.set(g.source, cur ? mergeGroup(cur, g) : g);
    } else (existing.has(g.fingerprint) ? known : fresh).push(g);
  }
  fresh.sort((a, b) => b.count - a.count || (b.lastSeenAt > a.lastSeenAt ? 1 : b.lastSeenAt < a.lastSeenAt ? -1 : 0));
  const admitted = fresh.slice(0, Math.max(0, maxNew));
  const spill = fresh.slice(admitted.length);
  for (const g of spill) {
    const o = overflow.get(g.source) ?? overflowGroup(g.source, g.firstSeenAt);
    overflow.set(g.source, mergeGroup(o, { ...o, count: g.count, firstSeenAt: g.firstSeenAt, lastSeenAt: g.lastSeenAt, sample: { message: g.message.slice(0, 300), route: g.route } }));
  }
  return { keep: [...known, ...admitted, ...overflow.values()], overflowed: spill.length, newGroups: admitted.length };
}

/** Store round trips in flight at once while reading and deleting pending files. */
const IO_CONCURRENCY = 8;

/** Runs `fn` over `items`, at most `limit` at a time, starting no new item once `stop()` says so. */
async function forEachLimited<T>(items: readonly T[], limit: number, stop: () => boolean, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length && !stop()) await fn(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

type G = typeof globalThis & { __pwErrorDrain?: { since: number; run: Promise<DrainStats> } | null };

/** A drain still marked running after this long is presumed stuck (a hung store call) and no longer blocks others. */
const DRAIN_LOCK_MS = 3 * 60_000;

/**
 * One drain at a time per process: two at once (an admin opening /admin and /admin/errors back to back, or a page
 * load while the previous fold still finishes in the background) would read the same files and count them twice.
 * A second caller returns at once with nothing folded — the running drain is doing the work — rather than waiting on
 * it (a store call that hangs must not hold up the daily cycle).
 */
export function drainBufferedErrors(opts: { deadline: number; maxFiles?: number; maxNewGroups?: number }): Promise<DrainStats> {
  const g = globalThis as G;
  const now = Date.now();
  if (g.__pwErrorDrain && now - g.__pwErrorDrain.since < DRAIN_LOCK_MS) return Promise.resolve({ files: 0, groups: 0, newGroups: 0, overflowed: 0 });
  const lock = { since: now, run: Promise.resolve<DrainStats>({ files: 0, groups: 0, newGroups: 0, overflowed: 0 }) };
  lock.run = drainAndAlert(opts).finally(() => {
    if (g.__pwErrorDrain === lock) g.__pwErrorDrain = null;
  });
  g.__pwErrorDrain = lock;
  return lock.run;
}

/**
 * The fold, then the owner alert for groups that are new or came back (lib/admin/errorAlerts.ts). The alert runs
 * even when the fold found nothing or failed: groups written directly by recordError never pass through the buffer.
 * It shares the fold's deadline and the one-at-a-time lock, and never throws.
 */
async function drainAndAlert(opts: { deadline: number; maxFiles?: number; maxNewGroups?: number }): Promise<DrainStats> {
  try {
    return await drainOnce(opts);
  } finally {
    await alertNewErrors({ deadline: opts.deadline });
  }
}

async function drainOnce(opts: { deadline: number; maxFiles?: number; maxNewGroups?: number }): Promise<DrainStats> {
  const stats: DrainStats = { files: 0, groups: 0, newGroups: 0, overflowed: 0 };
  if (!hasDatabase()) return stats;
  const left = () => opts.deadline - Date.now();
  const keys = (await listKeys(PENDING_PREFIX)).filter((k) => k.endsWith(".json")).sort().slice(0, opts.maxFiles ?? 200);
  const read: string[] = [];
  const merged = new Map<string, BufferedGroup>();
  await forEachLimited(keys, IO_CONCURRENCY, () => left() < 2_000, async (key) => {
    const file = await getJson<PendingFile>(key, { noCache: true });
    if (!file) {
      // Unreadable: most likely a store hiccup, so it stays for the next pass — unless it has been failing for a week.
      const t = keyTime(key);
      if (t !== null && Date.now() - t > STALE_MS) await deleteKey(key).catch(() => undefined);
      return;
    }
    const groups = Array.isArray(file.groups) ? file.groups.map(cleanGroup).filter((x): x is BufferedGroup => x !== null) : [];
    mergeAll(merged, groups);
    read.push(key);
  });
  if (read.length === 0) return stats;

  const all = [...merged.values()];
  const t = schema.errorGroups;
  const existing = new Set<string>();
  for (let i = 0; i < all.length; i += 500) {
    const fps = all.slice(i, i + 500).map((g) => g.fingerprint);
    const rows = await db().select({ fingerprint: t.fingerprint }).from(t).where(inArray(t.fingerprint, fps));
    for (const r of rows) existing.add(r.fingerprint);
  }
  const capped = capNewGroups(all, existing, opts.maxNewGroups ?? 100);
  for (let i = 0; i < capped.keep.length; i += 100) {
    const chunk = capped.keep.slice(i, i + 100);
    await db()
      .insert(t)
      .values(
        chunk.map((g) => ({
          fingerprint: g.fingerprint,
          source: g.source,
          severity: g.severity,
          route: g.route,
          message: g.message,
          sample: g.sample,
          count: g.count,
          firstSeenAt: new Date(g.firstSeenAt),
          lastSeenAt: new Date(g.lastSeenAt),
        })),
      )
      .onConflictDoUpdate({
        target: t.fingerprint,
        set: {
          count: sql`${t.count} + excluded.count`,
          lastSeenAt: sql`greatest(${t.lastSeenAt}, excluded.last_seen_at)`,
          sample: sql`coalesce(excluded.sample, ${t.sample})`,
          // Reopens a resolved group only if it happened again after it was resolved.
          resolvedAt: sql`case when ${t.resolvedAt} >= excluded.last_seen_at then ${t.resolvedAt} else null end`,
        },
      });
  }
  // Every file that was folded is deleted, deadline or not: one left behind would be counted again next pass.
  await forEachLimited(read, IO_CONCURRENCY, () => false, (key) =>
    deleteKey(key).catch((e) => console.error("[errors] could not delete buffered file", key, e instanceof Error ? e.message : e)),
  );
  stats.files = read.length;
  stats.groups = capped.keep.length;
  stats.newGroups = capped.newGroups;
  stats.overflowed = capped.overflowed;
  return stats;
}
