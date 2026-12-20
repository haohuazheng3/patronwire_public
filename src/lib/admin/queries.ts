/**
 * Reads for the admin console. Admin pages are the one place outside the cycles that query Neon on purpose; every
 * query here is bounded (LIMIT, or an aggregate over an indexed column) so a page load stays a few milliseconds of
 * compute. Plans are shown from subscriptions directly for display only — limit checks go through lib/entitlements.
 *
 * Every exported query starts with assertAdmin() (lib/admin/guard.ts): the data layer refuses without an admin
 * session, whatever page, layout or route calls it (tests/ops/admin-auth.test.ts checks all of them).
 */
import { and, asc, desc, eq, ilike, inArray, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { LIVE_STATUSES } from "@/lib/entitlements";
import { errorMessage } from "@/lib/errors";
import { assertAdmin } from "./guard";
import { drainBufferedErrors } from "./errorDrain";

const s = schema;

export const PAGE = 100;

/**
 * Browser and server request errors wait in the object store (lib/admin/errorBuffer.ts) until the daily cycle folds
 * them into error_groups. An admin looking at errors folds them first, so the inbox is current. Never throws and
 * never holds the page longer than about `budgetMs` (a suspended or unreachable database must not double the wait:
 * the queries below show their own errors); a fold cut short finishes, or is redone, on the next pass.
 */
export async function syncBufferedErrors(budgetMs = 4_000): Promise<void> {
  await assertAdmin();
  const drain = drainBufferedErrors({ deadline: Date.now() + budgetMs }).then(
    () => undefined,
    (e: unknown) => console.error("[admin] could not fold buffered errors", errorMessage(e)),
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([drain, new Promise<void>((resolve) => (timer = setTimeout(resolve, budgetMs + 1_000)))]);
  clearTimeout(timer);
}

/* ------------------------------------------------------------------ overview */

/** The project's storage limit on Neon's free plan (internal notes: 1 GB): the overview shows how close we are. */
export const DB_LIMIT_BYTES = 1024 ** 3;

export interface TableSize {
  table: string;
  rows: number;
  bytes: number;
}

export async function databaseSize(): Promise<{ bytes: number; tables: TableSize[] }> {
  await assertAdmin();
  const [size, tables] = await Promise.all([
    db().execute(sql`select pg_database_size(current_database())::bigint as bytes`),
    db().execute(sql`
      select relname as "table", n_live_tup::bigint as rows, pg_total_relation_size(relid)::bigint as bytes
      from pg_stat_user_tables order by pg_total_relation_size(relid) desc limit 40`),
  ]);
  return {
    bytes: Number((size.rows[0] as { bytes?: string | number } | undefined)?.bytes ?? 0),
    tables: (tables.rows as { table: string; rows: string | number; bytes: string | number }[]).map((r) => ({
      table: r.table,
      rows: Number(r.rows),
      bytes: Number(r.bytes),
    })),
  };
}

export interface StageRun {
  id: number;
  stage: string;
  runner: string;
  startedAt: Date;
  finishedAt: Date | null;
  ok: boolean | null;
  stats: Record<string, number> | null;
  error: string | null;
}

/** The newest run of every stage. */
export async function lastRunPerStage(): Promise<StageRun[]> {
  await assertAdmin();
  const r = await db().execute(sql`
    select distinct on (stage) id, stage, runner, started_at as "startedAt", finished_at as "finishedAt", ok, stats, error
    from ingest_runs order by stage, started_at desc`);
  return (r.rows as unknown as StageRun[]).map((x) => ({
    ...x,
    id: Number(x.id),
    startedAt: new Date(x.startedAt),
    finishedAt: x.finishedAt ? new Date(x.finishedAt) : null,
  }));
}

export interface StageSummary {
  stage: string;
  runs: number;
  failed: number;
  avgMs: number | null;
  maxMs: number | null;
}

/** Runs per stage in the last `hours`, with failures and durations. */
export async function stageSummary(hours = 24): Promise<StageSummary[]> {
  await assertAdmin();
  const r = await db().execute(sql`
    select stage, count(*)::int as runs, count(*) filter (where ok = false)::int as failed,
      avg(extract(epoch from (finished_at - started_at)) * 1000)::int as "avgMs",
      max(extract(epoch from (finished_at - started_at)) * 1000)::int as "maxMs"
    from ingest_runs where started_at > now() - make_interval(hours => ${hours})
    group by stage order by stage`);
  return r.rows as unknown as StageSummary[];
}

/** Row counts of the tables that matter, read from planner statistics (no table scans). */
export async function keyCounts(): Promise<Record<string, number>> {
  await assertAdmin();
  const r = await db().execute(sql`
    select relname as t, n_live_tup::bigint as n from pg_stat_user_tables
    where relname in ('brands','creators','content_items','sponsorships','creator_programs','intel_events','users','subscriptions','matches','push_subscriptions','domain_candidates','error_groups')`);
  return Object.fromEntries((r.rows as { t: string; n: string | number }[]).map((x) => [x.t, Number(x.n)]));
}

/** Work that waits on the owner: review queues, unanswered messages, open errors. */
export async function waitingCounts(): Promise<{ candidates: number; programs: number; disputed: number; contact: number; optOuts: number; errors: number }> {
  await assertAdmin();
  const r = await db().execute(sql`
    select
      (select count(*) from domain_candidates where status = 'pending')::int as candidates,
      (select count(*) from creator_programs where review_state = 'pending')::int as programs,
      (select count(*) from sponsorships where status = 'disputed' and hidden = false)::int as disputed,
      (select count(*) from contact_messages where handled_at is null)::int as contact,
      (select count(*) from opt_outs where processed_at is null)::int as "optOuts",
      (select count(*) from error_groups where resolved_at is null)::int as errors`);
  const row = (r.rows[0] ?? {}) as Record<string, number>;
  return {
    candidates: Number(row.candidates ?? 0),
    programs: Number(row.programs ?? 0),
    disputed: Number(row.disputed ?? 0),
    contact: Number(row.contact ?? 0),
    optOuts: Number(row.optOuts ?? 0),
    errors: Number(row.errors ?? 0),
  };
}

/** Oldest unprocessed opt-out: the 7-day removal promise is measured from it. */
export async function oldestOpenOptOut(): Promise<Date | null> {
  await assertAdmin();
  const [row] = await db().select({ at: s.optOuts.createdAt }).from(s.optOuts).where(isNull(s.optOuts.processedAt)).orderBy(asc(s.optOuts.createdAt)).limit(1);
  return row?.at ?? null;
}

/* ------------------------------------------------------------------ errors */

export async function errorGroups(opts: { all?: boolean; source?: string; limit?: number } = {}) {
  await assertAdmin();
  const where: SQL[] = [];
  if (!opts.all) where.push(isNull(s.errorGroups.resolvedAt));
  if (opts.source) where.push(eq(s.errorGroups.source, opts.source));
  return db()
    .select()
    .from(s.errorGroups)
    .where(where.length ? and(...where) : undefined)
    .orderBy(desc(s.errorGroups.lastSeenAt))
    .limit(opts.limit ?? 200);
}

export async function errorSummary(hours = 24): Promise<{ source: string; open: number; groups: number; hits: number }[]> {
  await assertAdmin();
  const r = await db().execute(sql`
    select source, count(*) filter (where resolved_at is null)::int as open, count(*)::int as groups, coalesce(sum(count), 0)::int as hits
    from error_groups where last_seen_at > now() - make_interval(hours => ${hours}) group by source order by source`);
  return r.rows as unknown as { source: string; open: number; groups: number; hits: number }[];
}

/* ------------------------------------------------------------------ pipeline */

export async function ingestRuns(opts: { stage?: string; failed?: boolean; page?: number } = {}) {
  await assertAdmin();
  const where: SQL[] = [];
  if (opts.stage) where.push(eq(s.ingestRuns.stage, opts.stage));
  if (opts.failed) where.push(eq(s.ingestRuns.ok, false));
  return db()
    .select()
    .from(s.ingestRuns)
    .where(where.length ? and(...where) : undefined)
    .orderBy(desc(s.ingestRuns.startedAt))
    .limit(PAGE)
    .offset((opts.page ?? 0) * PAGE);
}

export async function stageNames(): Promise<string[]> {
  await assertAdmin();
  const r = await db().execute(sql`select distinct stage from ingest_runs order by stage`);
  return (r.rows as { stage: string }[]).map((x) => x.stage);
}

/* ------------------------------------------------------------------ review */

export async function pendingCandidates(limit = 60) {
  await assertAdmin();
  return db()
    .select()
    .from(s.domainCandidates)
    .where(eq(s.domainCandidates.status, "pending"))
    .orderBy(desc(s.domainCandidates.creators), desc(s.domainCandidates.seen), desc(s.domainCandidates.lastSeenAt))
    .limit(limit);
}

export async function recentlyDecidedCandidates(limit = 20) {
  await assertAdmin();
  return db()
    .select()
    .from(s.domainCandidates)
    .where(inArray(s.domainCandidates.status, ["promoted", "rejected", "infra"]))
    .orderBy(desc(s.domainCandidates.lastSeenAt))
    .limit(limit);
}

export async function pendingPrograms(limit = 60) {
  await assertAdmin();
  return db()
    .select({
      id: s.creatorPrograms.id,
      title: s.creatorPrograms.title,
      url: s.creatorPrograms.url,
      applyUrl: s.creatorPrograms.applyUrl,
      kind: s.creatorPrograms.kind,
      platformHost: s.creatorPrograms.platformHost,
      payModel: s.creatorPrograms.payModel,
      payMin: s.creatorPrograms.payMin,
      payMax: s.creatorPrograms.payMax,
      commissionPct: s.creatorPrograms.commissionPct,
      cpmUsd: s.creatorPrograms.cpmUsd,
      summary: s.creatorPrograms.summary,
      requirements: s.creatorPrograms.requirements,
      status: s.creatorPrograms.status,
      confidence: s.creatorPrograms.confidence,
      source: s.creatorPrograms.source,
      fieldSources: s.creatorPrograms.fieldSources,
      firstSeenAt: s.creatorPrograms.firstSeenAt,
      brandName: s.brands.name,
      brandSlug: s.brands.slug,
      brandDomain: s.brands.domain,
    })
    .from(s.creatorPrograms)
    .leftJoin(s.brands, eq(s.brands.id, s.creatorPrograms.brandId))
    .where(eq(s.creatorPrograms.reviewState, "pending"))
    .orderBy(desc(s.creatorPrograms.confidence), desc(s.creatorPrograms.firstSeenAt))
    .limit(limit);
}

export async function disputedSponsorships(limit = 60) {
  await assertAdmin();
  return db()
    .select({
      id: s.sponsorships.id,
      kind: s.sponsorships.kind,
      confidence: s.sponsorships.confidence,
      signals: s.sponsorships.signals,
      evidence: s.sponsorships.evidence,
      evidenceUrl: s.sponsorships.evidenceUrl,
      source: s.sponsorships.source,
      observedAt: s.sponsorships.observedAt,
      detectedAt: s.sponsorships.detectedAt,
      brandName: s.brands.name,
      brandSlug: s.brands.slug,
      creatorTitle: s.creators.title,
      creatorSlug: s.creators.slug,
      platform: s.sponsorships.platform,
    })
    .from(s.sponsorships)
    .leftJoin(s.brands, eq(s.brands.id, s.sponsorships.brandId))
    .leftJoin(s.creators, eq(s.creators.id, s.sponsorships.creatorId))
    .where(and(eq(s.sponsorships.status, "disputed"), eq(s.sponsorships.hidden, false)))
    .orderBy(desc(s.sponsorships.detectedAt))
    .limit(limit);
}

/* ------------------------------------------------------------------ sources */

export async function sourcesWithCounts() {
  await assertAdmin();
  const [rows, counts] = await Promise.all([
    db().select().from(s.sources).orderBy(asc(s.sources.key)),
    db().execute(sql`
      select source, count(*)::int as n, count(*) filter (where hidden = false and status = 'active')::int as visible,
        max(detected_at) as "lastAt"
      from sponsorships group by source`),
  ]);
  const by = new Map((counts.rows as { source: string; n: number; visible: number; lastAt: string | null }[]).map((c) => [c.source, c]));
  return rows.map((r) => ({ ...r, sponsorships: Number(by.get(r.key)?.n ?? 0), visible: Number(by.get(r.key)?.visible ?? 0), lastAt: by.get(r.key)?.lastAt ?? null }));
}

/* ------------------------------------------------------------------ users */

export interface AdminUserRow {
  id: string;
  email: string;
  createdAt: Date;
  lastSeenAt: Date | null;
  trialEndsAt: Date | null;
  onboardedAt: Date | null;
  emailOptOut: boolean;
  plan: string | null;
  interval: string | null;
  status: string | null;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean | null;
  devices: number;
  rules: number;
  follows: number;
}

export async function adminUsers(opts: { q?: string; filter?: "paying" | "trial" | "all"; page?: number } = {}): Promise<AdminUserRow[]> {
  await assertAdmin();
  const where: SQL[] = [];
  if (opts.q) {
    const like = `%${opts.q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
    const cond = or(ilike(s.users.email, like), eq(s.users.id, opts.q));
    if (cond) where.push(cond);
  }
  if (opts.filter === "trial") where.push(sql`${s.users.trialEndsAt} > now()`);
  if (opts.filter === "paying") {
    where.push(sql`exists (select 1 from subscriptions x where x.user_id = ${s.users.id} and x.status in (${sql.join(LIVE_STATUSES.map((v) => sql`${v}`), sql`, `)}))`);
  }
  const rows = await db()
    .select({
      id: s.users.id,
      email: s.users.email,
      createdAt: s.users.createdAt,
      lastSeenAt: s.users.lastSeenAt,
      trialEndsAt: s.users.trialEndsAt,
      onboardedAt: s.users.onboardedAt,
      emailOptOut: s.users.emailOptOut,
      plan: sql<string | null>`(select x.plan from subscriptions x where x.user_id = ${s.users.id} and x.status in (${sql.join(LIVE_STATUSES.map((v) => sql`${v}`), sql`, `)}) order by x.updated_at desc limit 1)`,
      interval: sql<string | null>`(select x.interval from subscriptions x where x.user_id = ${s.users.id} order by x.updated_at desc limit 1)`,
      status: sql<string | null>`(select x.status from subscriptions x where x.user_id = ${s.users.id} order by x.updated_at desc limit 1)`,
      currentPeriodEnd: sql<Date | null>`(select x.current_period_end from subscriptions x where x.user_id = ${s.users.id} order by x.updated_at desc limit 1)`,
      cancelAtPeriodEnd: sql<boolean | null>`(select x.cancel_at_period_end from subscriptions x where x.user_id = ${s.users.id} order by x.updated_at desc limit 1)`,
      devices: sql<number>`(select count(*)::int from push_subscriptions p where p.user_id = ${s.users.id} and p.disabled_at is null)`,
      rules: sql<number>`(select count(*)::int from alert_rules r where r.user_id = ${s.users.id} and r.active)`,
      follows: sql<number>`(select count(*)::int from follows f where f.user_id = ${s.users.id})`,
    })
    .from(s.users)
    .where(where.length ? and(...where) : undefined)
    .orderBy(desc(s.users.createdAt))
    .limit(PAGE)
    .offset((opts.page ?? 0) * PAGE);
  return rows.map((r) => ({
    ...r,
    currentPeriodEnd: r.currentPeriodEnd ? new Date(r.currentPeriodEnd) : null,
    devices: Number(r.devices),
    rules: Number(r.rules),
    follows: Number(r.follows),
  }));
}

export async function userTotals(): Promise<{ users: number; new7d: number; trial: number; byPlan: Record<string, number> }> {
  await assertAdmin();
  const [u, p] = await Promise.all([
    db().execute(sql`
      select count(*)::int as users, count(*) filter (where created_at > now() - interval '7 days')::int as new7d,
        count(*) filter (where trial_ends_at > now())::int as trial from users`),
    db().execute(sql`
      select plan, count(distinct user_id)::int as n from subscriptions
      where status in (${sql.join(LIVE_STATUSES.map((v) => sql`${v}`), sql`, `)}) group by plan`),
  ]);
  const row = (u.rows[0] ?? {}) as { users?: number; new7d?: number; trial?: number };
  return {
    users: Number(row.users ?? 0),
    new7d: Number(row.new7d ?? 0),
    trial: Number(row.trial ?? 0),
    byPlan: Object.fromEntries((p.rows as { plan: string; n: number }[]).map((x) => [x.plan, Number(x.n)])),
  };
}

/* ------------------------------------------------------------------ messages / inbox / logs */

export async function contactMessages(opts: { open?: boolean; limit?: number } = {}) {
  await assertAdmin();
  return db()
    .select()
    .from(s.contactMessages)
    .where(opts.open ? isNull(s.contactMessages.handledAt) : undefined)
    .orderBy(sql`${s.contactMessages.handledAt} is not null`, desc(s.contactMessages.createdAt))
    .limit(opts.limit ?? 100);
}

export async function optOutRequests(opts: { open?: boolean; limit?: number } = {}) {
  await assertAdmin();
  return db()
    .select()
    .from(s.optOuts)
    .where(opts.open ? isNull(s.optOuts.processedAt) : undefined)
    .orderBy(sql`${s.optOuts.processedAt} is not null`, asc(s.optOuts.createdAt))
    .limit(opts.limit ?? 100);
}

export async function inboxMessages(limit = 60) {
  await assertAdmin();
  return db().select().from(s.inboxMessages).orderBy(desc(s.inboxMessages.receivedAt)).limit(limit);
}

const LEVELS = ["debug", "info", "warn", "error"];

export async function opsLogRows(opts: { level?: string; source?: string; q?: string; page?: number } = {}) {
  await assertAdmin();
  const where: SQL[] = [];
  const min = LEVELS.indexOf(opts.level ?? "info");
  if (min > 0) where.push(inArray(s.opsLog.level, LEVELS.slice(min)));
  if (opts.source) where.push(eq(s.opsLog.source, opts.source));
  if (opts.q) where.push(ilike(s.opsLog.message, `%${opts.q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`));
  return db()
    .select()
    .from(s.opsLog)
    .where(where.length ? and(...where) : undefined)
    .orderBy(desc(s.opsLog.at))
    .limit(PAGE)
    .offset((opts.page ?? 0) * PAGE);
}

export async function notificationRows(opts: { channel?: string; status?: string; page?: number } = {}) {
  await assertAdmin();
  const where: SQL[] = [];
  if (opts.channel) where.push(eq(s.notifications.channel, opts.channel));
  if (opts.status) where.push(eq(s.notifications.status, opts.status));
  return db()
    .select({ n: s.notifications, email: s.users.email })
    .from(s.notifications)
    .leftJoin(s.users, eq(s.users.id, s.notifications.userId))
    .where(where.length ? and(...where) : undefined)
    .orderBy(desc(s.notifications.createdAt))
    .limit(PAGE)
    .offset((opts.page ?? 0) * PAGE);
}

export async function stripeEventRows(page = 0) {
  await assertAdmin();
  return db().select().from(s.stripeEvents).orderBy(desc(s.stripeEvents.receivedAt)).limit(PAGE).offset(page * PAGE);
}

/** Admin logins and admin actions, newest first (the audit trail). */
export async function adminAudit(limit = 30) {
  await assertAdmin();
  return db()
    .select()
    .from(s.opsLog)
    .where(and(eq(s.opsLog.source, "web"), ilike(s.opsLog.message, "admin%"), isNotNull(s.opsLog.at)))
    .orderBy(desc(s.opsLog.at))
    .limit(limit);
}
