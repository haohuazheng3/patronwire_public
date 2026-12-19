/**
 * Stage bookkeeping: every stage writes one ingest_runs row (start, finish, ok, stats) and gets its own deadline
 * slice. A stage that throws is recorded as failed; the cycle continues with the next stage.
 */
import { eq, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { errorMessage, recordError } from "@/lib/errors";
import type { StageResult } from "./run";

export type StageStats = Record<string, number>;

export interface StageContext {
  /** Absolute ms timestamp this stage must stop by (stages check it between units of work). */
  deadline: number;
  stats: StageStats;
}

export function timeLeft(ctx: { deadline: number }, reserveMs = 0): number {
  return ctx.deadline - Date.now() - reserveMs;
}

export function bump(stats: StageStats, key: string, n = 1): void {
  stats[key] = (stats[key] ?? 0) + n;
}

export async function runStage(stage: string, deadline: number, fn: (ctx: StageContext) => Promise<void>): Promise<StageResult> {
  const t0 = Date.now();
  const ctx: StageContext = { deadline, stats: {} };
  let runId: number | null = null;
  try {
    const [row] = await db().insert(schema.ingestRuns).values({ stage, runner: process.env.VERCEL ? "vercel" : process.env.GITHUB_ACTIONS ? "actions" : "local" }).returning({ id: schema.ingestRuns.id });
    runId = row?.id ?? null;
  } catch (e) {
    console.error(`[ingest] ${stage}: could not open run row`, errorMessage(e));
  }
  let ok = true;
  let error: string | undefined;
  if (Date.now() >= deadline) {
    ok = true;
    ctx.stats.skipped = 1;
  } else {
    try {
      await fn(ctx);
    } catch (e) {
      ok = false;
      error = errorMessage(e).slice(0, 500);
      await recordError("cron", `ingest stage ${stage}: ${error}`, { stats: ctx.stats }, { route: "/api/cron" });
    }
  }
  const ms = Date.now() - t0;
  if (runId !== null) {
    try {
      await db()
        .update(schema.ingestRuns)
        .set({ finishedAt: sql`now()`, ok, stats: ctx.stats, error: error ?? null })
        .where(eq(schema.ingestRuns.id, runId));
    } catch (e) {
      console.error(`[ingest] ${stage}: could not close run row`, errorMessage(e));
    }
  }
  return { stage, ok, ms, stats: ctx.stats, ...(error ? { error } : {}) };
}

/** Small key/value state in app_state (cursors, last run instants). */
export async function getState<T>(key: string): Promise<T | null> {
  const rows = await db().select({ value: schema.appState.value }).from(schema.appState).where(eq(schema.appState.key, key)).limit(1);
  return (rows[0]?.value as T | undefined) ?? null;
}

export async function setState(key: string, value: unknown): Promise<void> {
  await db()
    .insert(schema.appState)
    .values({ key, value: value as never })
    .onConflictDoUpdate({ target: schema.appState.key, set: { value: value as never, updatedAt: sql`now()` } });
}

/** Run `fn` over items with at most `n` in flight (the Fetcher still serialises per host). */
export async function mapLimit<T>(items: T[], n: number, fn: (item: T) => Promise<void>, shouldStop: () => boolean = () => false): Promise<void> {
  let i = 0;
  const worker = async () => {
    while (i < items.length && !shouldStop()) {
      const item = items[i++];
      await fn(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
}
