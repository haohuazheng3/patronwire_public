/**
 * Daily retention (Neon free has 1 GB): bounded deletes so one pass never holds locks for long.
 *  - buffered error reports (object store, lib/admin/errorBuffer.ts) are folded into error_groups first
 *  - ops_log older than 30 days
 *  - expired rate_limits
 *  - notifications older than 180 days
 *  - matches dismissed more than 180 days ago; delivered or finished matches (sent, digested, coalesced, skipped)
 *    older than 180 days unless the member saved them. Pending/sending ones are never touched.
 *  - ingest_runs older than 90 days
 *  - failed link resolutions older than 30 days (retried on next sighting), any resolution older than 365 days
 *  - rejected / infra domain candidates unseen for 180 days
 *  - error groups not seen for 90 days, or resolved more than 90 days ago
 *  - test-inbox messages (inbox_messages) older than 30 days
 *  - contact messages handled more than 365 days ago (unhandled ones stay until someone handles them)
 * Deliberately kept: opt_outs (removal requests) — the record of what was removed and why is what lets us keep
 * honouring the removal (internal notes rule 6), so it is never deleted by age.
 * YouTube API data has its own 30-day refresh-or-delete (sources/youtube.ts).
 */
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { drainBufferedErrors } from "@/lib/admin/errorDrain";
import { timeLeft, type StageContext } from "./runs";

export const RETENTION_STEPS: { name: string; q: ReturnType<typeof sql> }[] = [
  { name: "opsLog", q: sql`delete from ops_log where ctid in (select ctid from ops_log where at < now() - interval '30 days' limit 20000)` },
  { name: "rateLimits", q: sql`delete from rate_limits where key in (select key from rate_limits where reset_at < now() limit 20000)` },
  { name: "notifications", q: sql`delete from notifications where ctid in (select ctid from notifications where created_at < now() - interval '180 days' limit 20000)` },
  { name: "matches", q: sql`delete from matches where ctid in (select ctid from matches where dismissed_at is not null and dismissed_at < now() - interval '180 days' limit 20000)` },
  {
    name: "matchesDone",
    q: sql`delete from matches where ctid in (select ctid from matches where saved_at is null and state in ('sent', 'digested', 'coalesced', 'skipped') and created_at < now() - interval '180 days' limit 20000)`,
  },
  { name: "ingestRuns", q: sql`delete from ingest_runs where ctid in (select ctid from ingest_runs where started_at < now() - interval '90 days' limit 20000)` },
  {
    name: "linkResolutions",
    q: sql`delete from link_resolutions where url_hash in (select url_hash from link_resolutions where (status not between 200 and 399 and resolved_at < now() - interval '30 days') or resolved_at < now() - interval '365 days' limit 20000)`,
  },
  { name: "domainCandidates", q: sql`delete from domain_candidates where domain in (select domain from domain_candidates where status in ('rejected', 'infra') and last_seen_at < now() - interval '180 days' limit 20000)` },
  {
    name: "errorGroups",
    q: sql`delete from error_groups where fingerprint in (select fingerprint from error_groups where last_seen_at < now() - interval '90 days' or (resolved_at is not null and resolved_at < now() - interval '90 days') limit 20000)`,
  },
  { name: "inboxMessages", q: sql`delete from inbox_messages where id in (select id from inbox_messages where received_at < now() - interval '30 days' limit 20000)` },
  { name: "contactMessages", q: sql`delete from contact_messages where id in (select id from contact_messages where handled_at < now() - interval '365 days' limit 20000)` },
];

export async function runRetention(ctx: StageContext): Promise<void> {
  if (timeLeft(ctx) > 15_000) {
    try {
      // Up to 1,000 files (a day of one busy instance flushing every few minutes is ~300): admin page loads fold only
      // what fits in a few seconds, so this pass is the one that has to keep the backlog from growing.
      const d = await drainBufferedErrors({ deadline: Date.now() + Math.min(60_000, timeLeft(ctx) - 10_000), maxFiles: 1_000 });
      ctx.stats.errorFiles = d.files;
      ctx.stats.errorGroupsFolded = d.groups;
      ctx.stats.errorOverflowed = d.overflowed;
    } catch (e) {
      // The files stay in the store for the next pass; the deletes below still run.
      console.error("[retention] folding buffered errors failed", e instanceof Error ? e.message : e);
      ctx.stats.errorDrainFailed = 1;
    }
  }
  for (const step of RETENTION_STEPS) {
    if (timeLeft(ctx) < 5_000) break;
    const res = await db().execute(step.q);
    ctx.stats[step.name] = (res as { rowCount?: number | null }).rowCount ?? 0;
  }
}
