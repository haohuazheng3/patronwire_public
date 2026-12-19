/**
 * SEND INSTANT: pending instant matches whose dueAt has come (quiet hours over) go out per user.
 *
 * Channel policy (PickupChecker's, lib/alerts/policy.ts): push to every enabled device first; a mobile device that
 * accepted the push → no email; desktop-only members, members whose phones stopped confirming, and members with
 * users.email_with_push get push + email; no device or every push failed → email. Never email an opted-out member.
 * Volume: more than COALESCE_OVER due at once → one "N new matches" push and one email; at most MAX_PUSHES_PER_HOUR
 * pushes per user per rolling hour (counted from notifications) — the excess waits for the digest. Every batch has
 * its own push tag / Topic (iOS keeps only the newest of two same-Topic pushes).
 *
 * Before sending, each due match is checked again (it may have waited hours for quiet hours to end): the event must
 * still be public (events.ts / visibility.ts: not retracted, creator not removed, source still on), and one of its
 * reasons must still stand under the plan in force (standing.ts: the rule still active, the brand still followed).
 * Nothing stands → skipped (it stays in the inbox); the plan no longer sends it instantly → its digest.
 *
 * Idempotency: rows are claimed (pending → sending) before anything is sent, so two overlapping cycles never send the
 * same match twice; a claim left behind by a crash is moved to the weekly digest after STUCK_AFTER_MS (never pushed
 * twice, never lost).
 */
import { and, asc, eq, gt, inArray, lt, lte, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { env } from "@/lib/env";
import { errorMessage, recordError } from "@/lib/errors";
import { logOps } from "@/lib/ops";
import { sendEmail } from "@/lib/mail/send";
import { alertEmail } from "@/lib/mail/templates/alert";
import type { MailItem } from "@/lib/mail/templates/item";
import { batchPayload, matchPayload } from "@/lib/push/payload";
import { enabledSubscriptionsFor, notifyPushStopped, pushConfigured, sendPushToRows, type PushRow } from "@/lib/push/server";
import { loadEventViews } from "./events";
import { entitlementsFor, type EntitlementCache } from "./match";
import { digestFallback, emailPlan, matchScore, planInstantBatch, wantsEmailToo } from "./policy";
import { loadEventTargets, loadUserSources } from "./sources";
import { instantVerdict, isFreeInstant, standingCadence, type EventTargets, type UserSources } from "./standing";
import { unsubscribeLinks } from "./unsubscribe";
import type { EventView } from "./types";

const { matches: m, notifications: n, users: u } = schema;
const STUCK_AFTER_MS = 20 * 60 * 1000;
const MAX_PER_PASS = 2_000;

export interface InstantStats {
  users: number;
  pushed: number;
  emailed: number;
  coalesced: number;
  demoted: number;
  skipped: number;
  errors: number;
}

interface Due { id: number; userId: string; eventId: number; reason: string; viaFollow: boolean; ruleIds: string[]; createdAt: Date }

type NotificationRow = typeof n.$inferInsert;

/** Claims left in 'sending' by a crashed run go to the weekly digest: maybe sent, so never pushed again. */
async function releaseStuck(now: Date): Promise<number> {
  const rows = await db()
    .update(m)
    .set({ state: "pending", mode: "weekly" })
    .where(and(eq(m.state, "sending"), lt(m.dueAt, new Date(now.getTime() - STUCK_AFTER_MS))))
    .returning({ id: m.id });
  return rows.length;
}

export async function sendInstantAlerts(opts: { deadline: number; cache: EntitlementCache; now?: Date }): Promise<InstantStats> {
  const now = opts.now ?? new Date();
  const stats: InstantStats = { users: 0, pushed: 0, emailed: 0, coalesced: 0, demoted: 0, skipped: 0, errors: 0 };
  const d = db();
  const released = await releaseStuck(now);
  if (released) await logOps("alerts", "warn", `${released} instant alert(s) left mid-send moved to the weekly digest`);

  const due: Due[] = await d
    .select({ id: m.id, userId: m.userId, eventId: m.eventId, reason: m.reason, viaFollow: m.viaFollow, ruleIds: m.ruleIds, createdAt: m.createdAt })
    .from(m)
    .where(and(eq(m.state, "pending"), eq(m.mode, "instant"), lte(m.dueAt, now)))
    .orderBy(asc(m.id))
    .limit(MAX_PER_PASS);
  if (due.length === 0) return stats;

  const byUser = new Map<string, Due[]>();
  for (const x of due) byUser.set(x.userId, [...(byUser.get(x.userId) ?? []), x]);
  const userIds = [...byUser.keys()];
  const followUsers = new Set(due.filter((x) => x.viaFollow).map((x) => x.userId));
  const [userRows, views, devicesByUser, pushCounts, sources, targets] = await Promise.all([
    d.select({ id: u.id, email: u.email, emailWithPush: u.emailWithPush, emailOptOut: u.emailOptOut, freeInstantUsedAt: u.freeInstantUsedAt }).from(u).where(inArray(u.id, userIds)),
    loadEventViews(due.map((x) => x.eventId)),
    pushConfigured() ? enabledSubscriptionsFor(userIds) : Promise.resolve(new Map<string, PushRow[]>()),
    d
      .select({ userId: n.userId, pushes: sql<number>`count(distinct ${n.providerId})::int` })
      .from(n)
      .where(and(inArray(n.userId, userIds), eq(n.channel, "push"), eq(n.status, "sent"), gt(n.createdAt, new Date(now.getTime() - 3_600_000))))
      .groupBy(n.userId),
    loadUserSources(userIds, followUsers),
    loadEventTargets(due.filter((x) => x.viaFollow).map((x) => x.eventId)),
  ]);
  const users = new Map(userRows.map((x) => [x.id, x]));
  const pushesLastHour = new Map(pushCounts.map((x) => [x.userId, Number(x.pushes) || 0]));

  for (const [userId, items] of byUser) {
    if (Date.now() > opts.deadline) break;
    const user = users.get(userId);
    try {
      if (!user) {
        await d.update(m).set({ state: "skipped" }).where(inArray(m.id, items.map((x) => x.id)));
        continue;
      }
      stats.users++;
      await deliverToUser({ user, items, views, sources: sources.get(userId) ?? { rules: [], follows: [] }, targets, devices: devicesByUser.get(userId) ?? [], pushesLastHour: pushesLastHour.get(userId) ?? 0, cache: opts.cache, now, stats });
    } catch (e) {
      stats.errors++;
      await recordError("cron", `instant alerts for a user failed: ${errorMessage(e)}`, { userId, matches: items.length }, { route: "alerts/instant" });
      // Whatever was claimed and not settled goes to the digest instead of hanging in 'sending'.
      await d.update(m).set({ state: "pending", mode: "weekly" }).where(and(inArray(m.id, items.map((x) => x.id)), eq(m.state, "sending"))).catch(() => undefined);
    }
  }
  return stats;
}

async function deliverToUser(ctx: {
  user: { id: string; email: string; emailWithPush: boolean; emailOptOut: boolean; freeInstantUsedAt: Date | null };
  items: Due[];
  views: Map<number, EventView>;
  sources: UserSources;
  targets: Map<number, EventTargets>;
  devices: PushRow[];
  pushesLastHour: number;
  cache: EntitlementCache;
  now: Date;
  stats: InstantStats;
}): Promise<void> {
  const { user, views, devices, now, stats } = ctx;
  const d = db();
  const ent = await entitlementsFor(ctx.cache, user.id);

  // An event that is no longer shown (retracted, creator removed, source switched off, brand hidden since), or a match
  // none of whose rules / follows still stands, is not sent.
  const verdicts = new Map(
    ctx.items.map((x) => [
      x.id,
      views.has(x.eventId)
        ? instantVerdict(standingCadence(ent.plan, x, ctx.sources, ctx.targets.get(x.eventId) ?? null, views.get(x.eventId)!.kind), isFreeInstant(x.createdAt, user.freeInstantUsedAt))
        : ({ kind: "skip" } as const),
    ]),
  );
  const gone = ctx.items.filter((x) => verdicts.get(x.id)!.kind === "skip");
  if (gone.length) {
    await d.update(m).set({ state: "skipped" }).where(and(inArray(m.id, gone.map((x) => x.id)), eq(m.state, "pending")));
    stats.skipped += gone.length;
  }
  // The plan no longer sends these instantly (a trial ended while they waited for quiet hours): their digest.
  for (const mode of ["daily", "weekly"] as const) {
    const down = ctx.items.filter((x) => { const v = verdicts.get(x.id)!; return v.kind === "demote" && v.mode === mode; });
    if (!down.length) continue;
    await d.update(m).set({ mode, dueAt: now }).where(and(inArray(m.id, down.map((x) => x.id)), eq(m.state, "pending")));
    stats.demoted += down.length;
  }
  const live = ctx.items.filter((x) => verdicts.get(x.id)!.kind === "send");
  if (live.length === 0) return;

  const plan = planInstantBatch(live.length, devices.length ? ctx.pushesLastHour : 0);
  if (plan.kind === "demote") {
    await d.update(m).set({ mode: digestFallback(ent.plan), dueAt: now }).where(inArray(m.id, live.map((x) => x.id)));
    stats.demoted += live.length;
    await logOps("alerts", "info", `hourly push cap reached: ${live.length} alert(s) moved to the digest`, { userId: user.id });
    return;
  }

  // Claim: only rows still pending are ours to send.
  const claimed = await d
    .update(m)
    .set({ state: "sending", dueAt: now }) // dueAt = claim time: releaseStuck reads it
    .where(and(inArray(m.id, live.map((x) => x.id)), eq(m.state, "pending")))
    .returning({ id: m.id });
  const claimedIds = new Set(claimed.map((x) => x.id));
  const items = live.filter((x) => claimedIds.has(x.id));
  if (items.length === 0) return;

  const coalesce = plan.kind === "coalesce" && items.length > 1;
  const records: NotificationRow[] = [];
  const pushedOk = new Set<number>();
  const allDisabled: PushRow[] = [];
  let anyPushOk = false;

  if (devices.length) {
    const started = Date.now();
    if (coalesce) {
      const payload = batchPayload(user.id, items.map((x) => views.get(x.eventId)!.title), now);
      const r = await sendPushToRows(devices, payload, { source: "alerts", ids: items.map((x) => x.id) });
      allDisabled.push(...r.disabledRows);
      const ok = r.sent > 0;
      anyPushOk ||= ok;
      for (const x of items) {
        if (ok) pushedOk.add(x.id);
        records.push({ userId: user.id, matchId: x.id, channel: "push", status: ok ? "sent" : "failed", providerId: payload.tag, error: ok ? null : r.errors[0]?.slice(0, 500) ?? null, latencyMs: Date.now() - started, createdAt: now });
      }
    } else {
      for (const x of items) {
        const v = views.get(x.eventId)!;
        const payload = matchPayload({ matchId: x.id, title: v.title, kindName: v.kindName, reason: x.reason, evidenceUrl: v.evidenceUrl }, now);
        const r = await sendPushToRows(devices, payload, { source: "alerts", ids: [x.id] });
        allDisabled.push(...r.disabledRows);
        const ok = r.sent > 0;
        anyPushOk ||= ok;
        if (ok) pushedOk.add(x.id);
        records.push({ userId: user.id, matchId: x.id, channel: "push", status: ok ? "sent" : "failed", providerId: payload.tag, error: ok ? null : r.errors[0]?.slice(0, 500) ?? null, latencyMs: Date.now() - started, createdAt: now });
      }
    }
    // Every device of the member went quiet at once: tell them (at most monthly) that alerts moved to email.
    if (!anyPushOk && allDisabled.length) await notifyPushStopped(user.id, user.email, allDisabled, now).catch(() => undefined);
  }

  const liveDevices = devices.filter((dv) => !allDisabled.some((x) => x.id === dv.id));
  const emailToo = wantsEmailToo(user.emailWithPush, liveDevices, now);
  const fallback = items.filter((x) => !pushedOk.has(x.id));
  const toEmail = emailPlan(items, fallback, liveDevices.length > 0, emailToo, user.emailOptOut || !user.email);
  let emailOk = false;
  if (toEmail.length) {
    const site = env.siteUrl();
    const unsub = unsubscribeLinks(user.id, site);
    // Best first: a long email lists only the first few in full (templates/alert.ts ALERT_MAX_ITEMS).
    const mailItems: MailItem[] = toEmail
      .map((x) => ({ matchId: x.id, reason: x.reason, event: views.get(x.eventId)!, score: matchScore(views.get(x.eventId)!, x.viaFollow) }))
      .sort((a, b) => b.score - a.score)
      .map(({ matchId, reason, event }) => ({ matchId, reason, event }));
    const started = Date.now();
    try {
      const id = await sendEmail(alertEmail({
        to: user.email,
        items: mailItems,
        site,
        manageUrl: `${site}/dashboard?tab=settings`,
        unsubscribeUrl: unsub.url,
        unsubscribeHeaders: unsub.headers,
        suggestPush: devices.length === 0,
        ref: `alert-${toEmail[0].id}-${now.getTime().toString(36)}`,
      }));
      emailOk = true;
      for (const x of toEmail) records.push({ userId: user.id, matchId: x.id, channel: "email", status: "sent", providerId: id || null, latencyMs: Date.now() - started, createdAt: now });
    } catch (e) {
      const msg = errorMessage(e).slice(0, 500);
      for (const x of toEmail) records.push({ userId: user.id, matchId: x.id, channel: "email", status: "failed", error: msg, createdAt: now });
      await recordError("cron", `alert email failed: ${msg}`, { userId: user.id, matches: toEmail.length }, { route: "alerts/instant" });
    }
  }
  if (records.length) await d.insert(n).values(records);

  // Settle every claimed row.
  const emailed = new Set(emailOk ? toEmail.map((x) => x.id) : []);
  const delivered = items.filter((x) => pushedOk.has(x.id) || emailed.has(x.id));
  const undelivered = items.filter((x) => !pushedOk.has(x.id) && !emailed.has(x.id));
  if (delivered.length) {
    await d.update(m).set({ state: coalesce ? "coalesced" : "sent", deliveredAt: now }).where(inArray(m.id, delivered.map((x) => x.id)));
  }
  if (undelivered.length) {
    // An email that failed is retried by the digest; a member with no device who opted out of email has no channel:
    // the match stays in their inbox only.
    const noChannel = user.emailOptOut || !user.email;
    if (noChannel) await d.update(m).set({ state: "skipped" }).where(inArray(m.id, undelivered.map((x) => x.id)));
    else await d.update(m).set({ state: "pending", mode: digestFallback(ent.plan), dueAt: now }).where(inArray(m.id, undelivered.map((x) => x.id)));
    if (noChannel) stats.skipped += undelivered.length;
    else stats.demoted += undelivered.length;
  }
  stats.pushed += pushedOk.size;
  stats.emailed += emailed.size;
  if (coalesce) stats.coalesced += delivered.length;
}
