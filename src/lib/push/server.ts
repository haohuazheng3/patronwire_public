/**
 * Web Push delivery (RFC 8030/8291/8292 via `web-push`, VAPID). Runs in the hourly alert cycle and in the
 * "Send a test" route. A 404/410 from the push service means the browser dropped the subscription: the row is
 * disabled (not deleted) so the dashboard can say so. 429/5xx/network failures are retried (1 s, 3 s, Retry-After
 * honoured); five such failures in a row also disable the row. 400/401/403/413 are our problem (payload, VAPID) and
 * land in the error inbox. Ported from a sibling product.
 *
 * What is written to a device row after its push was answered is bookkeeping: a write that fails is filed and never
 * thrown. The caller acts on the result (which matches reached a device), and an exception here would reach it as
 * "the send failed" for a push that is already on the member's screen, which queues the alert a second time.
 */
import webpush from "web-push";
import type { PgUpdateSetSource } from "drizzle-orm/pg-core";
import { and, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { env } from "@/lib/env";
import { errorMessage, recordError } from "@/lib/errors";
import { logOps } from "@/lib/ops";
import { sendEmail } from "@/lib/mail/send";
import { pushMessagesFor, type PushPayload } from "./payload";
import { classifyPushFailure, isPushServiceEndpoint, pushTopic, sendWithRetry, shouldDisableAfterFailures, type PushError } from "./policy";
import { receiptToken } from "./receipt";

export type PushRow = typeof schema.pushSubscriptions.$inferSelect;

export function pushConfigured(): boolean {
  return Boolean(env.vapidPublicKey() && env.vapidPrivateKey());
}

export interface DeliveryResult {
  sent: number;
  failed: number;
  /** Rows switched off by this call (410/404, or the 5th consecutive failure). */
  disabled: number;
  /** Subscription id of the first successful delivery. */
  firstId: string | null;
  errors: string[];
  /** The rows that were just disabled, so the caller can tell the user their device went quiet. */
  disabledRows: PushRow[];
}

/** Enabled subscriptions grouped by user id. */
export async function enabledSubscriptionsFor(userIds: string[]): Promise<Map<string, PushRow[]>> {
  const map = new Map<string, PushRow[]>();
  if (userIds.length === 0) return map;
  const rows = await db()
    .select()
    .from(schema.pushSubscriptions)
    .where(and(inArray(schema.pushSubscriptions.userId, [...new Set(userIds)]), isNull(schema.pushSubscriptions.disabledAt)));
  for (const r of rows) {
    const list = map.get(r.userId) ?? [];
    list.push(r);
    map.set(r.userId, list);
  }
  return map;
}

export async function enabledSubscriptionsForUser(userId: string): Promise<PushRow[]> {
  return (await enabledSubscriptionsFor([userId])).get(userId) ?? [];
}

export interface SendOptions {
  /** Seconds the push service keeps an undelivered push. Sponsorship news keeps for hours, not days: default 6 h. */
  ttlSec?: number;
  /** Where errors and ops lines are filed: the alert cycle or a web request (the test button). */
  source?: "alerts" | "web";
  /** The match ids this push reports: each device's receipt (sw.js) marks their notifications delivered. */
  ids?: number[];
}

/**
 * Sends one payload to every row. The Topic header comes from the tag (unique per batch), so a retried send of the
 * same alert collapses at the push service but two different alerts never do.
 */
export async function sendPushToRows(rows: PushRow[], payload: PushPayload, opts: SendOptions = {}): Promise<DeliveryResult> {
  const result: DeliveryResult = { sent: 0, failed: 0, disabled: 0, firstId: null, errors: [], disabledRows: [] };
  if (rows.length === 0) return result;
  const source = opts.source ?? "alerts";
  const errSource = source === "alerts" ? "cron" : "server";
  if (!pushConfigured()) {
    result.failed = rows.length;
    result.errors.push("VAPID keys are not configured");
    await recordError(errSource, "push: VAPID keys are not configured", { rows: rows.length });
    return result;
  }
  const sentAt = Date.now();
  const origin = env.siteUrl();
  const vapidDetails = { subject: env.vapidSubject(), publicKey: env.vapidPublicKey(), privateKey: env.vapidPrivateKey() };
  const topic = pushTopic(payload.tag);
  const ttl = opts.ttlSec ?? 6 * 3600;
  const started = Date.now();
  const now = new Date();
  const d = db();
  let attemptsTotal = 0;
  let declarative = 0;
  const ps = schema.pushSubscriptions;
  // Saves a device row's bookkeeping (see the header: filed, never thrown). A row left as it was only means the next
  // send finds the same thing out again.
  const book = async (row: PushRow, set: PgUpdateSetSource<typeof ps>): Promise<void> => {
    try {
      await d.update(ps).set(set).where(eq(ps.id, row.id));
    } catch (e) {
      await recordError(errSource, `push device row not updated after a send: ${errorMessage(e)}`, { subscriptionId: row.id, platform: row.platform });
    }
  };
  const deliver = async (row: PushRow): Promise<void> => {
    // Never POST to a host that is not a Web Push service (a row stored before the subscribe route checked hosts).
    if (!isPushServiceEndpoint(row.endpoint)) {
      const msg = "endpoint is not a known push service";
      result.failed++;
      result.disabled++;
      result.errors.push(msg);
      result.disabledRows.push({ ...row, disabledAt: now, lastError: msg });
      await book(row, { disabledAt: now, lastError: msg });
      return;
    }
    const to = { endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } };
    // Each device gets its own signed receipt token; an iPhone on declarative pushes gets the banner in the format iOS
    // shows by itself (payload.ts pushMessagesFor).
    const messages = pushMessagesFor(row, payload, receiptToken(row.id, opts.ids ?? [], sentAt, env.vapidPrivateKey()), origin, new Date(sentAt));
    const banner = messages[0];
    if (banner.body.startsWith('{"web_push"')) declarative++;
    const r = await sendWithRetry(() => webpush.sendNotification(to, banner.body, { TTL: banner.ttlSec ?? ttl, urgency: "high", topic, vapidDetails, timeout: 10_000 }));
    attemptsTotal += r.attempts;
    if (r.ok) {
      // The quiet receipt companion follows the banner under a Topic of its own (never the banner's: the push service
      // keeps one message per Topic for an offline phone): one try, short limit, its failure changes nothing.
      for (const m of messages.slice(1)) {
        attemptsTotal++;
        await webpush
          .sendNotification(to, m.body, { TTL: m.ttlSec ?? ttl, urgency: "high", topic: pushTopic(m.topicTag ?? `${payload.tag}-c`), vapidDetails, timeout: 3_000 })
          .catch(() => undefined);
      }
      result.sent++;
      if (!result.firstId) result.firstId = row.id;
      await book(row, { lastSentAt: now, lastError: null, failCount: 0 });
      return;
    }
    const err = r.error as PushError;
    const status = r.status;
    const msg = `${status ?? "?"} ${errorMessage(r.error)}`.slice(0, 300);
    result.failed++;
    result.errors.push(msg);
    const cls = classifyPushFailure(status);
    if (cls === "gone") {
      result.disabled++;
      result.disabledRows.push({ ...row, disabledAt: now, lastError: msg });
      await book(row, { disabledAt: now, lastError: msg });
      return;
    }
    if (cls === "config") {
      await recordError(errSource, `push rejected by the push service: ${status} ${errorMessage(r.error).slice(0, 120)}`, {
        subscriptionId: row.id, platform: row.platform, status, body: String(err?.body ?? "").slice(0, 300), tag: payload.tag,
      });
    }
    const failures = (row.failCount ?? 0) + 1;
    if (shouldDisableAfterFailures(failures)) {
      result.disabled++;
      result.disabledRows.push({ ...row, disabledAt: now, lastError: msg, failCount: failures });
      await book(row, { disabledAt: now, lastError: `${failures} failures in a row; last: ${msg}`.slice(0, 300), failCount: failures });
      await recordError(errSource, `push subscription disabled after ${failures} consecutive failures (${row.platform})`, { subscriptionId: row.id, last: msg });
    } else {
      await book(row, { lastError: msg, failCount: sql`${ps.failCount} + 1` });
    }
  };
  await Promise.all(
    rows.map(async (row) => {
      try {
        await deliver(row);
      } catch (e) {
        // Building or signing the message threw, before anything was sent (after the push service has answered,
        // nothing in deliver throws): this device got nothing. One row's exception must not reject the whole call
        // while the other devices' sends are still under way.
        result.failed++;
        result.errors.push(`? ${errorMessage(e)}`.slice(0, 300));
        await recordError(errSource, `push to a device failed unexpectedly: ${errorMessage(e)}`, { subscriptionId: row.id, platform: row.platform, tag: payload.tag });
      }
    }),
  );
  const level = result.sent === 0 ? "warn" : result.failed ? "info" : "debug";
  await logOps(source, level, `push ${payload.kind}: ${result.sent}/${rows.length} sent, ${result.failed} failed, ${result.disabled} disabled`, {
    tag: payload.tag, topic, ttl, attempts: attemptsTotal, ms: Date.now() - started, errors: result.errors.slice(0, 3), ...(declarative ? { declarative } : {}),
  });
  return result;
}

const PUSH_STOPPED_EMAIL_EVERY_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * One email when every device of a member went quiet at once (iOS drops the subscription when the Home Screen app is
 * deleted; browsers when site data is cleared): a member who never opens the app would otherwise never learn their
 * alerts moved to email. users.push_stopped_notified_at keeps it to one email per 30 days: it is claimed before the
 * email is sent (a conditional update, so two cycles never both send, and a write that fails afterwards cannot make
 * the next cycle send it again) and put back if the send fails.
 */
export async function notifyPushStopped(userId: string, email: string, disabledRows: PushRow[], now = new Date()): Promise<boolean> {
  if (disabledRows.length === 0 || !email) return false;
  const d = db();
  const users = schema.users;
  const [u] = await d.select({ at: users.pushStoppedNotifiedAt, optOut: users.emailOptOut }).from(users).where(eq(users.id, userId)).limit(1);
  if (!u || u.optOut) return false;
  const since = new Date(now.getTime() - PUSH_STOPPED_EMAIL_EVERY_MS);
  if (u.at && u.at > since) return false;
  const [claimed] = await d
    .update(users)
    .set({ pushStoppedNotifiedAt: now })
    .where(and(eq(users.id, userId), or(isNull(users.pushStoppedNotifiedAt), lt(users.pushStoppedNotifiedAt, since))))
    .returning({ id: users.id });
  if (!claimed) return false;
  const platforms = new Set(disabledRows.map((r) => r.platform));
  const device = platforms.has("ios") ? "iPhone" : platforms.has("android") ? "Android phone" : platforms.has("desktop") ? "computer" : "device";
  const site = env.siteUrl();
  const text = [
    `Your ${device} stopped accepting PatronWire notifications, so your alerts will come by email for now.`,
    "",
    platforms.has("ios")
      ? `To get them on your phone again, open PatronWire from your Home Screen (add it again from Safari if you deleted it) and turn notifications back on: ${site}/install`
      : `To get them as notifications again, open PatronWire on that device and turn notifications back on: ${site}/dashboard?tab=settings`,
    "",
    "This usually happens when the app was removed, notifications were switched off in the system settings, or the browser's site data was cleared.",
    "",
    "— PatronWire",
  ].join("\n");
  try {
    await sendEmail({ to: email, subject: `Notifications stopped on your ${device}`, text, kind: "push_stopped" });
  } catch (e) {
    await recordError("cron", `push stopped email failed: ${errorMessage(e)}`, { userId });
    // Not sent: the claim goes back, so the next time every device goes quiet the member is told.
    await d.update(users).set({ pushStoppedNotifiedAt: u.at }).where(eq(users.id, userId)).catch((e2) => recordError("cron", `push stopped email not sent and its claim not released: ${errorMessage(e2)}`, { userId }));
    return false;
  }
  await logOps("alerts", "info", "push stopped email sent", { userId, devices: disabledRows.length, device });
  return true;
}
