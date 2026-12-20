/**
 * Error reports that anonymous traffic can trigger never write Neon (internal notes rule 1: public traffic never touches
 * the database). Browser reports (/api/errors) and server request errors (instrumentation.ts onRequestError — public
 * page renders included) are grouped in memory per server instance, by the same fingerprint error_groups uses, and
 * written to the object store in batches: one small file per flush under ops/errors/pending/. However hard a bot
 * hammers /api/errors, or however many crawler hits a broken template throws on, the database hears nothing until the
 * daily cycle (retention) or an admin opening /admin or /admin/errors folds the files into error_groups
 * (lib/admin/errorDrain.ts).
 *
 * When a flush happens (checked on each report): the first error of an instance at once; after that, a window holding
 * a group this instance has not written before goes out as soon as NEW_GROUP_GAP_MS has passed since the last write
 * (a new problem reaches the store within about a minute, not only when a later error happens to land after the full
 * window), and a window of repeats only every FLUSH_EVERY_MS. A serverless instance can be stopped without notice, so
 * what waits in memory is at risk: the short gap for new groups limits that to repeat counts and groups that appeared
 * in the last minute before the instance went quiet for good. Writes stay bounded: at most one per NEW_GROUP_GAP_MS
 * per instance, whatever the traffic.
 */
import { errorFingerprint, errorMessage, type ErrorSource } from "@/lib/errors";
import { putJson } from "@/lib/readmodel/store";

export const PENDING_PREFIX = "ops/errors/pending/";
export const FLUSH_EVERY_MS = 5 * 60_000;
/** A window holding a group this instance never wrote is flushed once this much time has passed since the last write. */
export const NEW_GROUP_GAP_MS = 60_000;
/** How many already-written fingerprints an instance remembers (forgetting only means one earlier write). */
const MAX_WRITTEN_MEMORY = 1_000;
/** Distinct groups one instance keeps per flush window; anything new beyond that is counted in one overflow group per source. */
export const MAX_GROUPS_PER_FLUSH = 25;
export const OVERFLOW_ROUTE = "(overflow)";
export const OVERFLOW_MESSAGE = "Too many distinct errors at once: the rest were only counted here (the sample shows the latest one)";

export interface BufferedGroup {
  fingerprint: string;
  source: ErrorSource;
  severity: "error" | "warn";
  route: string | null;
  message: string;
  sample: Record<string, unknown> | null;
  count: number;
  firstSeenAt: string;
  lastSeenAt: string;
}

export interface PendingFile {
  v: 1;
  groups: BufferedGroup[];
}

export interface ErrorInput {
  source: ErrorSource;
  message: string;
  sample?: Record<string, unknown> | null;
  route?: string | null;
  severity?: "error" | "warn";
}

/** Same caps as error_groups rows written by recordError. */
function capSample(sample: Record<string, unknown> | null | undefined): Record<string, unknown> | null {
  if (!sample) return null;
  const json = JSON.stringify(sample);
  return json.length <= 6_000 ? sample : { truncated: json.slice(0, 6_000) };
}

export function overflowGroup(source: ErrorSource, at: string, count = 0): BufferedGroup {
  return {
    fingerprint: errorFingerprint(source, OVERFLOW_ROUTE, OVERFLOW_MESSAGE),
    source,
    severity: "warn",
    route: OVERFLOW_ROUTE,
    message: OVERFLOW_MESSAGE,
    sample: null,
    count,
    firstSeenAt: at,
    lastSeenAt: at,
  };
}

/** Adds `b` into `a` (same fingerprint): counts add up, the window widens, the newest sample wins. */
export function mergeGroup(a: BufferedGroup, b: BufferedGroup): BufferedGroup {
  const newer = b.lastSeenAt >= a.lastSeenAt;
  return {
    ...a,
    count: a.count + b.count,
    firstSeenAt: b.firstSeenAt < a.firstSeenAt ? b.firstSeenAt : a.firstSeenAt,
    lastSeenAt: newer ? b.lastSeenAt : a.lastSeenAt,
    sample: newer ? (b.sample ?? a.sample) : (a.sample ?? b.sample),
  };
}

/** One instance's errors since the last flush, grouped and counted. Pure (no I/O): unit-tested. */
export class ErrorBuffer {
  private groups = new Map<string, BufferedGroup>();
  /** 0 = never flushed: the first error of an instance is written at once. */
  private lastFlush = 0;
  /** A group this instance has not written before was opened (or groups were put back after a failed write). */
  private fresh = false;
  /** Fingerprints this instance has already written: their repeats wait for the full window. Bounded. */
  private written = new Set<string>();
  constructor(
    private maxGroups = MAX_GROUPS_PER_FLUSH,
    private flushEveryMs = FLUSH_EVERY_MS,
    private newGroupGapMs = NEW_GROUP_GAP_MS,
  ) {}

  get size(): number {
    return this.groups.size;
  }

  /** Counts one occurrence. True when it opened a new group in this window (worth one log line). */
  add(e: ErrorInput, now = Date.now()): boolean {
    const at = new Date(now).toISOString();
    const route = e.route ?? null;
    const fingerprint = errorFingerprint(e.source, route, e.message);
    const found = this.groups.get(fingerprint);
    if (found) {
      found.count++;
      found.lastSeenAt = at;
      if (e.sample) found.sample = capSample(e.sample);
      return false;
    }
    if (this.groups.size >= this.maxGroups) {
      const o = overflowGroup(e.source, at);
      const existing = this.groups.get(o.fingerprint) ?? o;
      existing.count++;
      existing.lastSeenAt = at;
      existing.sample = { message: e.message.slice(0, 300), route };
      this.groups.set(o.fingerprint, existing);
      if (existing === o && !this.written.has(o.fingerprint)) this.fresh = true;
      return existing === o;
    }
    if (!this.written.has(fingerprint)) this.fresh = true;
    this.groups.set(fingerprint, {
      fingerprint,
      source: e.source,
      severity: e.severity ?? "error",
      route,
      message: e.message.slice(0, 1000),
      sample: capSample(e.sample),
      count: 1,
      firstSeenAt: at,
      lastSeenAt: at,
    });
    return true;
  }

  /**
   * Something is waiting and either the last flush is at least one window old, or a group this instance never wrote
   * before opened since and the last flush is at least NEW_GROUP_GAP_MS old.
   */
  due(now = Date.now()): boolean {
    if (this.groups.size === 0) return false;
    const since = now - this.lastFlush;
    return since >= this.flushEveryMs || (this.fresh && since >= this.newGroupGapMs);
  }

  /** Hands over everything waiting and starts a new window. */
  take(now = Date.now()): BufferedGroup[] {
    const out = [...this.groups.values()];
    this.groups.clear();
    this.lastFlush = now;
    this.fresh = false;
    if (this.written.size + out.length > MAX_WRITTEN_MEMORY) this.written.clear();
    for (const g of out) this.written.add(g.fingerprint);
    return out;
  }

  /** Puts groups back after a failed write, merged with whatever arrived meanwhile (retried at the next due flush). */
  restore(groups: BufferedGroup[]): void {
    for (const g of groups) {
      const cur = this.groups.get(g.fingerprint);
      this.groups.set(g.fingerprint, cur ? mergeGroup(g, cur) : g);
    }
    if (groups.length) this.fresh = true;
  }
}

/** Sortable, unique key per flush: ops/errors/pending/2026-12-19T10-07-00-000Z-1a2b3c4d.json */
export function pendingKey(now = Date.now()): string {
  const id = globalThis.crypto?.randomUUID?.().slice(0, 8) ?? Math.random().toString(36).slice(2, 10);
  return `${PENDING_PREFIX}${new Date(now).toISOString().replace(/[:.]/g, "-")}-${id}.json`;
}

type G = typeof globalThis & { __pwErrorBuffer?: ErrorBuffer };

/** One buffer per server process (route bundles and instrumentation may each load this module). */
function processBuffer(): ErrorBuffer {
  const g = globalThis as G;
  return (g.__pwErrorBuffer ??= new ErrorBuffer());
}

/**
 * Counts an error for the error inbox without touching Neon. Logs the first occurrence of each group per window to
 * the function log; writes the window to the object store when it is due. Never throws.
 */
export async function bufferError(e: ErrorInput, now = Date.now()): Promise<void> {
  try {
    // `next build` prerenders with production env on a CI runner: build-time failures stay in the build log.
    if (process.env.NEXT_PHASE === "phase-production-build") {
      console.error(`[${e.source}] ${e.message}`);
      return;
    }
    const buf = processBuffer();
    if (buf.add(e, now)) console.error(`[${e.source}] ${e.message}`, e.sample ? JSON.stringify(e.sample).slice(0, 2000) : "");
    if (!buf.due(now)) return;
    const groups = buf.take(now);
    try {
      await putJson(pendingKey(now), { v: 1, groups } satisfies PendingFile);
    } catch (err) {
      buf.restore(groups);
      console.error("[errors] could not write buffered errors to the store", errorMessage(err));
    }
  } catch (err) {
    console.error("[errors] could not buffer error", err);
  }
}
