/**
 * The once-a-day operations jobs that are not part of ingest: the backup of what cannot be rebuilt, then the Search
 * Console pull. One call for the daily cycle, which hands over the time it can spare; nothing here has its own cron.
 *
 * Each job is isolated: one failing (or being skipped) never stops the other, and a failure is recorded in the error
 * inbox and reflected in `ok`, so the cycle's heartbeat says "finished with errors" and the watchdog tells the owner.
 * The backup runs first and gets the larger share — a missed backup is the costlier miss; the pull is idempotent and
 * simply catches up tomorrow. One ops_log line per run says what was written, so the Logs panel shows the last backup.
 */
import { hasDatabase } from "@/lib/db";
import { errorMessage, recordError } from "@/lib/errors";
import { logOps } from "@/lib/ops";
import { pullGscDaily, type GscResult } from "@/lib/seo/gsc";
import { backupCritical, type BackupResult } from "./backup";

/** Kept for the pull at the end of the window (its own minimum is two request timeouts). */
const GSC_RESERVE_MS = 45_000;

export interface DailyOpsReport {
  ok: boolean;
  /** What was written; null when nothing was (no database, or it failed — then `errors` says why). */
  backup: BackupResult | null;
  gsc: GscResult | null;
  errors: string[];
}

export interface DailyOpsJobs {
  backup: (opts: { deadline: number }) => Promise<BackupResult | null>;
  gsc: (opts: { deadline: number }) => Promise<GscResult>;
  hasDatabase: () => boolean;
  record: (message: string) => Promise<void>;
  log: (message: string, data: Record<string, unknown>) => Promise<void>;
}

const defaultJobs: DailyOpsJobs = {
  backup: (o) => backupCritical(o),
  gsc: (o) => pullGscDaily(o),
  hasDatabase,
  record: (message) => recordError("cron", message, undefined, { route: "/api/cron/daily" }),
  log: (message, data) => logOps("cron", "info", message, data),
};

/** Never throws. */
export async function runDailyOps(opts: { deadline: number }, jobs: DailyOpsJobs = defaultJobs): Promise<DailyOpsReport> {
  const report: DailyOpsReport = { ok: true, backup: null, gsc: null, errors: [] };
  const fail = async (what: string, e: unknown) => {
    const message = `${what}: ${errorMessage(e)}`;
    report.ok = false;
    report.errors.push(message.slice(0, 300));
    await jobs.record(message).catch(() => undefined);
  };
  try {
    report.backup = await jobs.backup({ deadline: opts.deadline - GSC_RESERVE_MS });
    // null with a database configured means it ran out of time: a day without a backup must not pass unnoticed.
    if (report.backup === null && jobs.hasDatabase()) await fail("daily backup", "skipped — not enough time left in the daily cycle");
  } catch (e) {
    await fail("daily backup", e);
  }
  try {
    report.gsc = await jobs.gsc({ deadline: opts.deadline });
  } catch (e) {
    await fail("search console pull", e);
  }
  const b = report.backup;
  const g = report.gsc;
  await jobs
    .log(`daily ops: backup ${b ? `${b.key} (${b.rows} rows, ${b.bytes} bytes)` : "not written"}; search console ${g ? ("skipped" in g ? `skipped (${g.skipped})` : `${g.days} days, ${g.rows} rows`) : "failed"}`, {
      backup: b,
      gsc: g,
      errors: report.errors,
    })
    .catch(() => undefined);
  return report;
}
