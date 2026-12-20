/**
 * New error → one email to the owner. Runs after every fold of the buffered errors (lib/admin/errorDrain.ts: the
 * hourly cycle, the daily retention stage, an admin opening the console), so it only ever runs while the database is
 * awake anyway, and it covers both ways a group is born: folded from the buffer, or written at once by recordError.
 *
 * What is reported: an unresolved group of severity error that was seen in the last LOOKBACK_MS and has never been
 * reported, or that was reported, marked resolved in the admin console, and then happened again. A group that keeps
 * recurring while still open is reported once — the deep health check stays red for it, the inbox counts it.
 *
 * Where "already reported" lives: one app_state row per fingerprint (key "err_alert:<fingerprint>"), not a column on
 * error_groups. The claim is a single INSERT … ON CONFLICT, so two folds overlapping on different instances (06:07
 * runs the hourly and the daily cycle together; an admin can open the console mid-cycle) cannot both send. Resolving
 * a group re-arms its row without touching the row's time, which is what enforces "at most once per REPEAT_AFTER_MS
 * per fingerprint" for a group that is resolved and comes straight back. Rows of groups that retention has deleted
 * are removed here, so the same error returning months later counts as new.
 *
 * Never throws, and a failed send gives the claim back (the groups are reported by the next fold instead of being
 * silently marked as told).
 */
import { eq, inArray, sql } from "drizzle-orm";
import { db, hasDatabase, schema } from "@/lib/db";
import { env } from "@/lib/env";
import { errorMessage } from "@/lib/errors";
import { notifyOwnerSent } from "./notify";

export const ALERT_STATE_PREFIX = "err_alert:";
/** The same fingerprint is not reported twice within this window, even when it is resolved and comes back at once. */
export const REPEAT_AFTER_MS = 6 * 3_600_000;
/** How far back an unreported group is still worth an email (also bounds the first run after this ships). */
export const LOOKBACK_MS = 7 * 86_400_000;
/** Groups listed per email; the rest stay unclaimed and go out with the next fold. */
export const MAX_PER_EMAIL = 25;
/** The scan is skipped when less than this is left before the caller's deadline (three statements and one send). */
const MIN_TIME_MS = 2_500;
/**
 * A send that has not answered by then (or by the caller's deadline, whichever is first) counts as failed and the
 * claim is given back: if the mail did go out after all, the worst case is the same group reported once more.
 */
const SEND_TIMEOUT_MS = 10_000;

export interface AlertCandidate {
  fingerprint: string;
  source: string;
  route: string | null;
  message: string;
  count: number;
  firstSeenAt: Date | null;
  lastSeenAt: Date | null;
  /** Reported before, resolved since, and seen again. */
  reopened: boolean;
}

export interface ErrorAlertDeps {
  /** Owner address and mail key are both set. */
  configured: () => boolean;
  candidates: (now: number, limit: number) => Promise<AlertCandidate[]>;
  /** Atomically marks fingerprints as reported; returns the ones this caller won. */
  claim: (fingerprints: string[], now: number) => Promise<string[]>;
  /** Undoes a claim after a failed send. */
  release: (groups: readonly AlertCandidate[], now: number) => Promise<void>;
  prune: () => Promise<void>;
  send: (subject: string, text: string) => Promise<boolean>;
  site: () => string;
}

export function alertStateKey(fingerprint: string): string {
  return `${ALERT_STATE_PREFIX}${fingerprint}`;
}

const brief = (s: string, max: number) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

const stamp = (d: Date | null) => (d && Number.isFinite(d.getTime()) ? `${d.toISOString().slice(0, 16).replace("T", " ")} UTC` : "unknown");

/** The email for a batch of groups (pure). `more` = further groups are waiting for the next report. */
export function errorAlertEmail(groups: readonly AlertCandidate[], opts: { site: string; more?: boolean }): { subject: string; text: string } {
  const back = groups.filter((g) => g.reopened).length;
  const fresh = groups.length - back;
  const parts = [fresh ? `${fresh} new` : "", back ? `${back} back after being resolved` : ""].filter(Boolean).join(", ");
  const lines = groups.flatMap((g, i) => [
    `${i + 1}. [${g.source}] ${g.route ?? "(no route)"} — ${brief(g.message, 200)}${g.reopened ? " (back after being resolved)" : ""}`,
    `   seen ${g.count}× · first ${stamp(g.firstSeenAt)} · last ${stamp(g.lastSeenAt)}`,
  ]);
  const site = opts.site.replace(/\/$/, "");
  return {
    subject: `New errors (${groups.length})`,
    text: [
      `${groups.length} error group${groups.length === 1 ? "" : "s"} to look at (${parts}).`,
      "",
      ...lines,
      ...(opts.more ? ["", "More are waiting: they follow in the next report."] : []),
      "",
      `Error inbox: ${site}/admin/errors`,
      `Console: ${site}/admin`,
      "",
      "Each group is reported once. Mark it resolved in the inbox when it is fixed: it is reported again only if it comes back after that.",
    ].join("\n"),
  };
}

/**
 * A timestamp column from a raw `db().execute` row: the driver hands these over as strings (only the query builder
 * maps them to Date), which left every alert reading "first unknown · last unknown".
 */
export function rowDate(v: unknown): Date | null {
  const d = v instanceof Date ? v : typeof v === "string" || typeof v === "number" ? new Date(v) : null;
  return d && Number.isFinite(d.getTime()) ? d : null;
}

const { appState } = schema;

const defaultDeps: ErrorAlertDeps = {
  configured: () => Boolean(env.ownerEmail() && env.resendKey()),
  async candidates(now, limit) {
    const r = await db().execute(sql`
      select g.fingerprint, g.source, g.route, g.message, g.count, g.first_seen_at, g.last_seen_at,
             (s.key is not null and coalesce(s.value ->> 'retry', '') <> 'true') as reopened
      from error_groups g
      left join app_state s on s.key = ${ALERT_STATE_PREFIX} || g.fingerprint
      where g.resolved_at is null
        and g.severity <> 'warn'
        and g.last_seen_at > ${new Date(now - LOOKBACK_MS)}
        and (s.key is null or ((s.value ->> 'rearmed') = 'true' and s.updated_at < ${new Date(now - REPEAT_AFTER_MS)}))
      order by g.last_seen_at desc
      limit ${limit}`);
    return ((r.rows ?? []) as Record<string, unknown>[]).map((row) => ({
      fingerprint: String(row.fingerprint),
      source: String(row.source),
      route: typeof row.route === "string" ? row.route : null,
      message: String(row.message ?? ""),
      count: Number(row.count ?? 1),
      firstSeenAt: rowDate(row.first_seen_at),
      lastSeenAt: rowDate(row.last_seen_at),
      reopened: row.reopened === true,
    }));
  },
  async claim(fingerprints, now) {
    if (!fingerprints.length) return [];
    const at = new Date(now);
    const rows = await db()
      .insert(appState)
      .values(fingerprints.map((fp) => ({ key: alertStateKey(fp), value: { at: at.toISOString() }, updatedAt: at })))
      .onConflictDoUpdate({
        target: appState.key,
        set: { value: sql`excluded.value`, updatedAt: sql`excluded.updated_at` },
        // An existing row is taken over only when it was re-armed (resolved since) and its last report is old enough.
        setWhere: sql`(${appState.value} ->> 'rearmed') = 'true' and ${appState.updatedAt} < ${new Date(now - REPEAT_AFTER_MS)}`,
      })
      .returning({ key: appState.key });
    return rows.map((r) => r.key.slice(ALERT_STATE_PREFIX.length));
  },
  async release(groups, now) {
    // Re-armed and back-dated past the repeat window: the next scan picks these up again. "retry" keeps a group that
    // was never actually reported from being labelled as one that came back.
    const eligible = new Date(now - REPEAT_AFTER_MS - 60_000);
    for (const reopened of [false, true]) {
      const keys = groups.filter((g) => g.reopened === reopened).map((g) => alertStateKey(g.fingerprint));
      if (!keys.length) continue;
      await db()
        .update(appState)
        .set({ value: reopened ? { rearmed: true } : { rearmed: true, retry: true }, updatedAt: eligible })
        .where(inArray(appState.key, keys));
    }
  },
  async prune() {
    await db().execute(sql`
      delete from app_state
      where starts_with(key, ${ALERT_STATE_PREFIX})
        and not exists (select 1 from error_groups g where g.fingerprint = substr(app_state.key, ${ALERT_STATE_PREFIX.length + 1}))`);
  },
  send: (subject, text) => notifyOwnerSent(subject, text, "errors"),
  site: () => env.siteUrl(),
};

export interface ErrorAlertResult {
  alerted: number;
  skipped?: "mail not configured" | "no database" | "no time" | "send failed" | "failed";
}

/** Emails the owner about error groups that are new or came back after being resolved. Never throws. */
export async function alertNewErrors(opts: { deadline: number; now?: number }, deps: ErrorAlertDeps = defaultDeps): Promise<ErrorAlertResult> {
  const now = opts.now ?? Date.now();
  try {
    if (deps === defaultDeps && !hasDatabase()) return { alerted: 0, skipped: "no database" };
    if (!deps.configured()) return { alerted: 0, skipped: "mail not configured" };
    // The deadline is wall-clock time; `now` only moves the reporting windows (tests pass their own).
    if (opts.deadline - Date.now() < MIN_TIME_MS) return { alerted: 0, skipped: "no time" };
    const found = await deps.candidates(now, MAX_PER_EMAIL + 1);
    if (found.length === 0) {
      await deps.prune();
      return { alerted: 0 };
    }
    const batch = found.slice(0, MAX_PER_EMAIL);
    const won = new Set(await deps.claim(batch.map((g) => g.fingerprint), now));
    const mine = batch.filter((g) => won.has(g.fingerprint));
    if (mine.length === 0) return { alerted: 0 };
    const mail = errorAlertEmail(mine, { site: deps.site(), more: found.length > MAX_PER_EMAIL });
    // The mail provider's client has no timeout of its own, and this runs inside the collection cycle.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waitMs = Math.max(1_000, Math.min(SEND_TIMEOUT_MS, opts.deadline - Date.now()));
    const sent = await Promise.race([
      deps.send(mail.subject, mail.text).catch(() => false),
      new Promise<boolean>((resolve) => (timer = setTimeout(() => resolve(false), waitMs))),
    ]);
    clearTimeout(timer);
    if (!sent) {
      await deps.release(mine, now);
      return { alerted: 0, skipped: "send failed" };
    }
    return { alerted: mine.length };
  } catch (e) {
    console.error("[errors] new-error alert failed", errorMessage(e));
    return { alerted: 0, skipped: "failed" };
  }
}

/**
 * Called when a group is marked resolved: if it was reported, its row is re-armed so a recurrence is reported again.
 * The row's time is left alone on purpose — it is the time of the last report, which the repeat window counts from.
 * Never throws (resolving must not fail over this).
 */
export async function rearmErrorAlert(fingerprint: string): Promise<void> {
  try {
    await db()
      .update(appState)
      .set({ value: sql`${appState.value} || '{"rearmed": true}'::jsonb` })
      .where(eq(appState.key, alertStateKey(fingerprint)));
  } catch (e) {
    console.error("[errors] could not re-arm the alert for a resolved group", errorMessage(e));
  }
}
