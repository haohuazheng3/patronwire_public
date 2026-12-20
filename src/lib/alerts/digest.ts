/**
 * DIGESTS: once a user's local clock reaches their digest hour, their pending daily matches go out in one email;
 * on Mondays the weekly ones too (in the same email when both are due). Also one push "Your digest is ready".
 *
 * A member whose plan has no daily digest (a trial that ended, a downgrade) has their pending daily matches moved to the
 * weekly digest the first time their daily digest hour comes round (digestCadences), so nothing is left behind.
 * Before the email is built every match is checked again: the event must still be public (events.ts) and one of its
 * rules or follows must still stand (standing.ts); the rest are skipped (they stay in the inbox).
 *
 * Idempotent, per period and per match:
 *  - the digests row (unique user × cadence × period) is written before the email is sent and removed again if the
 *    send fails or the digest could not be put together, so a retried cycle never sends a period twice and a failed
 *    one is retried;
 *  - each match is claimed for its digest before the send (matches.digest_id). After the send the digest row is
 *    marked as sent first (match_count > 0), then its matches are closed. Should closing them fail, they are still
 *    pending when the next digest comes round, and that digest closes them instead of sending them again (prepare).
 *    A claim whose digest row is gone, or was never marked as sent, counts for nothing: the match goes out with the
 *    next digest.
 * Every write after the send is retried and files its own failure (writeback.ts). Emails go through Resend's batch
 * endpoint (lib/mail/send.ts sendEmailBatch), 100 per request, each with List-Unsubscribe headers.
 *
 * Webhooks (Studio; webhookSend.ts): once a digest is settled its matches are posted to the webhooks of the rules
 * they came from, one message per rule. The period row keeps a digest, and so its webhook messages, from going out
 * twice; a match already posted when it was an instant alert is left out.
 */
import { and, asc, eq, inArray, isNotNull, lte, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { env } from "@/lib/env";
import { errorMessage, recordError } from "@/lib/errors";
import { logOps } from "@/lib/ops";
import { PLANS, type PlanId } from "@/lib/plans";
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
import { deliverRuleWebhooks, type WebhookItem } from "./webhookSend";
import { writeBack } from "./writeback";

const { matches: m, digests: dg, notifications: n, users: u } = schema;
const ROUTE = "alerts/digest";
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
  /** Webhook messages accepted / not accepted by the member's endpoint. */
  webhooks: number;
  webhooksFailed: number;
}

interface Prepared {
  userId: string;
  email: string;
  optedOut: boolean;
  plan: PlanId;
  /** The digest's matches as the webhooks of their rules get them. */
  hookItems: WebhookItem[];
  /** digest row id per cadence written for this send */
  rows: { id: number; cadence: DigestCadence; matchIds: number[] }[];
  mail: EmailInput | null;
  count: number;
  /** The cadence named in the email / push (weekly wins when both go together). */
  cadence: DigestCadence;
}

export async function sendDigests(opts: { deadline: number; cache: EntitlementCache; now?: Date }): Promise<DigestStats> {
  const now = opts.now ?? new Date();
  const stats: DigestStats = { due: 0, emails: 0, pushes: 0, matches: 0, errors: 0, webhooks: 0, webhooksFailed: 0 };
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
        await recordError("cron", `digest prepare failed: ${errorMessage(e)}`, { userId: user.id }, { route: ROUTE });
      }
    }
    if (prepared.length === 0) continue;
    const mails = prepared.filter((p) => p.mail);
    let ids: string[] = [];
    try {
      ids = await sendEmailBatch(mails.map((p) => p.mail!));
    } catch (e) {
      stats.errors++;
      await recordError("cron", `digest batch send failed: ${errorMessage(e)}`, { users: mails.length }, { route: ROUTE });
      // Nothing went out: free the periods for the next cycle (the matches' claims go with the rows they point to).
      // Opted-out users (no email) are settled below anyway.
      await releasePeriods(mails.flatMap((p) => p.rows.map((r) => r.id)), { users: mails.length });
      for (const p of mails) p.rows = [];
    }
    const providerByUser = new Map(mails.map((p, k) => [p.userId, ids[k] ?? null]));
    stats.emails += mails.filter((p) => p.rows.length).length;
    await settle(prepared, providerByUser, now, stats, opts.deadline);
  }
  if (stats.due) await logOps("alerts", stats.errors ? "warn" : "info", `digests: ${stats.emails} email(s), ${stats.pushes} push(es), ${stats.matches} match(es)`, { ...stats });
  return stats;
}

/**
 * Gives digest periods back after nothing was sent for them, so the next cycle (still inside the digest hour's window:
 * time.ts digestDue) tries again. If the rows cannot be removed the period counts as gone and its matches wait for
 * the next one: filed, not sent twice.
 */
async function releasePeriods(rowIds: number[], sample: Record<string, unknown>): Promise<void> {
  if (rowIds.length === 0) return;
  await writeBack("digest periods not released after nothing was sent", () => db().delete(dg).where(inArray(dg.id, rowIds)), { route: ROUTE, sample: { ...sample, rows: rowIds.length } });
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
  // Matches an earlier digest carried and could not close afterwards (settle): its row says it was sent, so they are
  // closed here and never go out a second time.
  await d
    .update(m)
    .set({ state: "digested", deliveredAt: now })
    .where(and(eq(m.userId, user.id), eq(m.state, "pending"), isNotNull(m.digestId), sql`exists (select 1 from ${dg} where ${dg.id} = ${m.digestId} and ${dg.matchCount} > 0)`));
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
  try {
    return await compose(user, rows, ent.plan, now);
  } catch (e) {
    // The digest could not be put together and nothing was sent: the period must not count as gone.
    await releasePeriods(rows.map((r) => r.id), { userId: user.id });
    throw e;
  }
}

/** Reads, re-checks and claims the matches of the digest rows just written, and builds the email. */
async function compose(
  user: { id: string; email: string; emailOptOut: boolean },
  rows: Prepared["rows"],
  planId: PlanId,
  now: Date,
): Promise<Prepared | null> {
  const d = db();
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
  const keep = (x: (typeof list)[number]) => views.has(x.eventId) && standingCadence(planId, x, src, targets.get(x.eventId) ?? null, views.get(x.eventId)!.kind) != null;
  const usable = list.filter(keep);
  const hidden = list.filter((x) => !keep(x));
  if (hidden.length) await d.update(m).set({ state: "skipped" }).where(inArray(m.id, hidden.map((x) => x.id)));
  for (const r of rows) r.matchIds = usable.filter((x) => x.mode === r.cadence).map((x) => x.id);
  const count = usable.length;
  if (count === 0) {
    await d.delete(dg).where(inArray(dg.id, rows.map((r) => r.id)));
    return null;
  }
  // Claimed before the send: which digest carried a match must be on record before the email leaves, or a failed
  // write afterwards could not be told from a match that was never sent.
  for (const r of rows) {
    if (r.matchIds.length) await d.update(m).set({ digestId: r.id }).where(and(inArray(m.id, r.matchIds), eq(m.state, "pending")));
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
      free: planId === "free",
      feedDelayDays: PLANS[planId].limits.feedDelayDays,
      site,
      manageUrl: `${site}/dashboard?tab=settings`,
      unsubscribeUrl: unsub.url,
      unsubscribeHeaders: unsub.headers,
      ref: `digest-${rows.map((r) => r.id).join("-")}`,
    });
  }
  const hookItems = usable.map((x) => ({ matchId: x.id, ruleIds: x.ruleIds, event: views.get(x.eventId)! }));
  return { userId: user.id, email: user.email, optedOut, plan: planId, hookItems, rows, mail, count, cadence };
}

/**
 * After the batch: mark the digests as sent and close their matches, write notifications, push "your digest is ready".
 * The emails have left, so nothing here may be skipped because an earlier write failed: each one stands alone.
 */
async function settle(prepared: Prepared[], providerByUser: Map<string, string | null>, now: Date, stats: DigestStats, deadline: number): Promise<void> {
  const d = db();
  const settled = prepared.filter((p) => p.rows.length);
  if (settled.length === 0) return;
  const devices = pushConfigured() ? await enabledSubscriptionsFor(settled.map((p) => p.userId)).catch(async (e) => {
    stats.errors++;
    await recordError("cron", `digest push devices not read: ${errorMessage(e)}`, { users: settled.length }, { route: ROUTE });
    return new Map<string, PushRow[]>();
  }) : new Map<string, PushRow[]>();
  for (const p of settled) {
    try {
      const sample = { userId: p.userId };
      let saved = true;
      for (const r of p.rows) {
        if (r.matchIds.length === 0) continue;
        // The digest row first (one row by primary key): it is what a later digest goes by should closing the matches fail.
        saved = (await writeBack("digest sent but not marked sent", () => d.update(dg).set({ matchCount: r.matchIds.length }).where(eq(dg.id, r.id)), { route: ROUTE, sample: { ...sample, digestId: r.id } })) && saved;
        saved = (await writeBack("digest sent but its matches not closed", () => d.update(m).set({ state: "digested", digestId: r.id, deliveredAt: now }).where(and(inArray(m.id, r.matchIds), eq(m.state, "pending"))), { route: ROUTE, sample: { ...sample, digestId: r.id, matches: r.matchIds.length } })) && saved;
      }
      stats.matches += p.count;
      const mainRow = p.rows.find((r) => r.cadence === p.cadence) ?? p.rows[0];
      // One attempt: a repeated INSERT whose first answer was lost would write the row twice.
      saved = (await writeBack("digest notification not saved", () => d.insert(n).values({
        userId: p.userId, digestId: mainRow.id, channel: "email",
        status: p.mail ? "sent" : "skipped", providerId: providerByUser.get(p.userId) ?? null, error: p.mail ? null : "opted out of email", createdAt: now,
      }), { route: ROUTE, sample, delaysMs: [] })) && saved;
      const rows = devices.get(p.userId) ?? [];
      if (rows.length) {
        const payload = digestPayload(p.userId, p.cadence, p.count, now);
        const res = await sendPushToRows(rows, payload, { source: "alerts", ttlSec: 12 * 3600 });
        if (res.sent > 0) stats.pushes++;
        saved = (await writeBack("digest notification not saved", () => d.insert(n).values({ userId: p.userId, digestId: mainRow.id, channel: "push", status: res.sent > 0 ? "sent" : "failed", providerId: payload.tag, error: res.sent > 0 ? null : res.errors[0]?.slice(0, 500) ?? null, createdAt: now }), { route: ROUTE, sample, delaysMs: [] })) && saved;
      }
      if (!saved) stats.errors++;
    } catch (e) {
      stats.errors++;
      await recordError("cron", `digest settle failed: ${errorMessage(e)}`, { userId: p.userId }, { route: ROUTE });
    }
  }
  // After every member's email and push are settled, so a slow endpoint holds up nobody's digest.
  for (const p of settled) {
    const hooks = await deliverRuleWebhooks({ userId: p.userId, plan: p.plan, items: p.hookItems, now, deadline });
    stats.webhooks += hooks.posted;
    stats.webhooksFailed += hooks.failed;
  }
}
