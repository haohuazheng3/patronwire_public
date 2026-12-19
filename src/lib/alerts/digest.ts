/**
 * DIGESTS: once a user's local clock reaches their digest hour, their pending daily matches go out in one email;
 * on Mondays the weekly ones too (in the same email when both are due). Also one push "Your digest is ready".
 *
 * A member whose plan has no daily digest (a trial that ended, a downgrade) has their pending daily matches moved to the
 * weekly digest the first time their daily digest hour comes round (digestCadences), so nothing is left behind.
 * Before the email is built every match is checked again: the event must still be public (events.ts) and one of its
 * rules or follows must still stand (standing.ts); the rest are skipped (they stay in the inbox).
 *
 * Idempotent: the digests row (unique user × cadence × period) is written before the email is sent and removed again
 * if the send fails, so a retried cycle never sends a period twice and a failed one is retried. Emails go through
 * Resend's batch endpoint (lib/mail/send.ts sendEmailBatch), 100 per request, each with List-Unsubscribe headers.
 */
import { and, asc, eq, inArray, lte } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { env } from "@/lib/env";
import { errorMessage, recordError } from "@/lib/errors";
import { logOps } from "@/lib/ops";
import { PLANS } from "@/lib/plans";
import { sendEmailBatch, type EmailInput } from "@/lib/mail/send";
import { digestEmail } from "@/lib/mail/templates/digest";
import type { MailItem } from "@/lib/mail/templates/item";
import { digestPayload } from "@/lib/push/payload";
import { enabledSubscriptionsFor, pushConfigured, sendPushToRows, type PushRow } from "@/lib/push/server";
import { loadEventViews } from "./events";
import { entitlementsFor, type EntitlementCache } from "./match";
import { digestCadences, matchScore } from "./policy";
import { loadEventTargets, loadUserSources } from "./sources";
import { standingCadence } from "./standing";
import { digestDue, periodKey, safeZone, type DigestCadence } from "./time";
import { unsubscribeLinks } from "./unsubscribe";

const { matches: m, digests: dg, notifications: n, users: u } = schema;
/** Users handled per Resend batch request. */
const CHUNK = 50;
/** Matches read per digest (the email lists 25 in full; the inbox has the rest). */
const MAX_ITEMS = 200;

export interface DigestStats {
  due: number;
  emails: number;
  pushes: number;
  matches: number;
  errors: number;
}

interface Prepared {
  userId: string;
  email: string;
  optedOut: boolean;
  /** digest row id per cadence written for this send */
  rows: { id: number; cadence: DigestCadence; matchIds: number[] }[];
  mail: EmailInput | null;
  count: number;
  /** The cadence named in the email / push (weekly wins when both go together). */
  cadence: DigestCadence;
}

export async function sendDigests(opts: { deadline: number; cache: EntitlementCache; now?: Date }): Promise<DigestStats> {
  const now = opts.now ?? new Date();
  const stats: DigestStats = { due: 0, emails: 0, pushes: 0, matches: 0, errors: 0 };
  const d = db();
  const pending = await d
    .selectDistinct({ userId: m.userId, mode: m.mode })
    .from(m)
    .where(and(eq(m.state, "pending"), inArray(m.mode, ["daily", "weekly"]), lte(m.dueAt, now)))
    .limit(20_000);
  if (pending.length === 0) return stats;
  const modesByUser = new Map<string, Set<DigestCadence>>();
  for (const x of pending) modesByUser.set(x.userId, new Set([...(modesByUser.get(x.userId) ?? []), x.mode as DigestCadence]));

  const userIds = [...modesByUser.keys()];
  const userRows: { id: string; email: string; digestHour: number; timezone: string; emailOptOut: boolean }[] = [];
  for (let i = 0; i < userIds.length; i += 1000) {
    userRows.push(...(await d.select({ id: u.id, email: u.email, digestHour: u.digestHour, timezone: u.timezone, emailOptOut: u.emailOptOut }).from(u).where(inArray(u.id, userIds.slice(i, i + 1000)))));
  }

  // Whose digest is due now, and which cadences.
  const due: { user: (typeof userRows)[number]; cadences: DigestCadence[] }[] = [];
  for (const user of userRows) {
    const tz = safeZone(user.timezone);
    const modes = modesByUser.get(user.id) ?? new Set();
    const cadences: DigestCadence[] = [];
    if (modes.has("daily") && digestDue("daily", now, tz, user.digestHour)) cadences.push("daily");
    if (modes.has("weekly") && digestDue("weekly", now, tz, user.digestHour)) cadences.push("weekly");
    if (cadences.length) due.push({ user, cadences });
  }
  stats.due = due.length;

  for (let i = 0; i < due.length; i += CHUNK) {
    if (Date.now() > opts.deadline) break;
    const chunk = due.slice(i, i + CHUNK);
    const prepared: Prepared[] = [];
    for (const { user, cadences } of chunk) {
      try {
        const p = await prepare(user, cadences, opts.cache, now);
        if (p) prepared.push(p);
      } catch (e) {
        stats.errors++;
        await recordError("cron", `digest prepare failed: ${errorMessage(e)}`, { userId: user.id }, { route: "alerts/digest" });
      }
    }
    if (prepared.length === 0) continue;
    const mails = prepared.filter((p) => p.mail);
    let ids: string[] = [];
    try {
      ids = await sendEmailBatch(mails.map((p) => p.mail!));
    } catch (e) {
      stats.errors++;
      await recordError("cron", `digest batch send failed: ${errorMessage(e)}`, { users: mails.length }, { route: "alerts/digest" });
      // Nothing went out: free the periods for the next cycle. Opted-out users (no email) are settled below anyway.
      const failedRows = mails.flatMap((p) => p.rows.map((r) => r.id));
      if (failedRows.length) await d.delete(dg).where(inArray(dg.id, failedRows)).catch(() => undefined);
      for (const p of mails) p.rows = [];
    }
    const providerByUser = new Map(mails.map((p, k) => [p.userId, ids[k] ?? null]));
    stats.emails += mails.filter((p) => p.rows.length).length;
    await settle(prepared, providerByUser, now, stats);
  }
  if (stats.due) await logOps("alerts", stats.errors ? "warn" : "info", `digests: ${stats.emails} email(s), ${stats.pushes} push(es), ${stats.matches} match(es)`, { ...stats });
  return stats;
}

async function prepare(
  user: { id: string; email: string; digestHour: number; timezone: string; emailOptOut: boolean },
  wanted: DigestCadence[],
  cache: EntitlementCache,
  now: Date,
): Promise<Prepared | null> {
  const d = db();
  const ent = await entitlementsFor(cache, user.id);
  const tz = safeZone(user.timezone);
  // A downgraded member's pending daily matches move to the weekly digest (and go out now if that is due).
  const plan = digestCadences(ent.plan, wanted, digestDue("weekly", now, tz, user.digestHour));
  if (plan.moveDailyToWeekly) {
    await d.update(m).set({ mode: "weekly" }).where(and(eq(m.userId, user.id), eq(m.state, "pending"), eq(m.mode, "daily")));
  }
  const cadences = plan.cadences;
  if (cadences.length === 0) return null;
  const rows: Prepared["rows"] = [];
  for (const cadence of cadences) {
    const [row] = await d
      .insert(dg)
      .values({ userId: user.id, cadence, periodKey: periodKey(cadence, now, tz), matchCount: 0, sentAt: now })
      .onConflictDoNothing({ target: [dg.userId, dg.cadence, dg.periodKey] })
      .returning({ id: dg.id });
    if (row) rows.push({ id: row.id, cadence, matchIds: [] });
  }
  if (rows.length === 0) return null; // this period already went out
  const list = await d
    .select({ id: m.id, eventId: m.eventId, mode: m.mode, reason: m.reason, viaFollow: m.viaFollow, ruleIds: m.ruleIds })
    .from(m)
    .where(and(eq(m.userId, user.id), eq(m.state, "pending"), inArray(m.mode, rows.map((r) => r.cadence)), lte(m.dueAt, now)))
    .orderBy(asc(m.id))
    .limit(MAX_ITEMS);
  const viaFollow = list.filter((x) => x.viaFollow);
  const [views, sources, targets] = await Promise.all([
    loadEventViews(list.map((x) => x.eventId)),
    loadUserSources([user.id], new Set(viaFollow.length ? [user.id] : [])),
    loadEventTargets(viaFollow.map((x) => x.eventId)),
  ]);
  const src = sources.get(user.id) ?? { rules: [], follows: [] };
  // Still public, and still wanted: a rule deleted or paused, or a brand unfollowed since, takes its matches out.
  const keep = (x: (typeof list)[number]) => views.has(x.eventId) && standingCadence(ent.plan, x, src, targets.get(x.eventId) ?? null, views.get(x.eventId)!.kind) != null;
  const usable = list.filter(keep);
  const hidden = list.filter((x) => !keep(x));
  if (hidden.length) await d.update(m).set({ state: "skipped" }).where(inArray(m.id, hidden.map((x) => x.id)));
  for (const r of rows) r.matchIds = usable.filter((x) => x.mode === r.cadence).map((x) => x.id);
  const count = usable.length;
  if (count === 0) {
    await d.delete(dg).where(inArray(dg.id, rows.map((r) => r.id)));
    return null;
  }
  const cadence: DigestCadence = rows.some((r) => r.cadence === "weekly") ? "weekly" : "daily";
  const items: MailItem[] = usable
    .map((x) => ({ matchId: x.id, reason: x.reason, event: views.get(x.eventId)!, score: matchScore(views.get(x.eventId)!, x.viaFollow) }))
    .sort((a, b) => b.score - a.score)
    .map(({ matchId, reason, event }) => ({ matchId, reason, event }));
  const optedOut = user.emailOptOut || !user.email;
  let mail: EmailInput | null = null;
  if (!optedOut) {
    const site = env.siteUrl();
    const unsub = unsubscribeLinks(user.id, site);
    mail = digestEmail({
      to: user.email,
      cadence,
      items,
      free: ent.plan === "free",
      feedDelayDays: PLANS[ent.plan].limits.feedDelayDays,
      site,
      manageUrl: `${site}/dashboard?tab=settings`,
      unsubscribeUrl: unsub.url,
      unsubscribeHeaders: unsub.headers,
      ref: `digest-${rows.map((r) => r.id).join("-")}`,
    });
  }
  return { userId: user.id, email: user.email, optedOut, rows, mail, count, cadence };
}

/** After the batch: mark matches digested, write counts and notifications, push "your digest is ready". */
async function settle(prepared: Prepared[], providerByUser: Map<string, string | null>, now: Date, stats: DigestStats): Promise<void> {
  const d = db();
  const settled = prepared.filter((p) => p.rows.length);
  if (settled.length === 0) return;
  const devices = pushConfigured() ? await enabledSubscriptionsFor(settled.map((p) => p.userId)) : new Map<string, PushRow[]>();
  for (const p of settled) {
    try {
      for (const r of p.rows) {
        if (r.matchIds.length) await d.update(m).set({ state: "digested", digestId: r.id, deliveredAt: now }).where(and(inArray(m.id, r.matchIds), eq(m.state, "pending")));
        await d.update(dg).set({ matchCount: r.matchIds.length }).where(eq(dg.id, r.id));
      }
      stats.matches += p.count;
      const mainRow = p.rows.find((r) => r.cadence === p.cadence) ?? p.rows[0];
      await d.insert(n).values({
        userId: p.userId, digestId: mainRow.id, channel: "email",
        status: p.mail ? "sent" : "skipped", providerId: providerByUser.get(p.userId) ?? null, error: p.mail ? null : "opted out of email", createdAt: now,
      });
      const rows = devices.get(p.userId) ?? [];
      if (rows.length) {
        const payload = digestPayload(p.userId, p.cadence, p.count, now);
        const res = await sendPushToRows(rows, payload, { source: "alerts", ttlSec: 12 * 3600 });
        await d.insert(n).values({ userId: p.userId, digestId: mainRow.id, channel: "push", status: res.sent > 0 ? "sent" : "failed", providerId: payload.tag, error: res.sent > 0 ? null : res.errors[0]?.slice(0, 500) ?? null, createdAt: now });
        if (res.sent > 0) stats.pushes++;
      }
    } catch (e) {
      stats.errors++;
      await recordError("cron", `digest settle failed: ${errorMessage(e)}`, { userId: p.userId }, { route: "alerts/digest" });
    }
  }
}
