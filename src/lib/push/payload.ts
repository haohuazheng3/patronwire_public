/**
 * What a push notification carries. The service worker (public/sw.js) reads exactly these fields, so keep them small:
 * push services cap payloads at 4 KB and iOS shows about two lines of body. Pure: unit-tested.
 */
import { phoneConfirms } from "./platform";

export type PushKind = "match" | "batch" | "digest" | "test";

export interface PushPayload {
  /** Payload schema version; bump when sw.js needs to tell old and new apart. */
  v: 1;
  kind: PushKind;
  title: string;
  body: string;
  /** Same-origin path the notification opens. */
  url: string;
  /**
   * Notifications with the same tag replace each other, and the Topic header is derived from it (server.ts). Every
   * batch gets its own tag (match id or user + send time): a stable Topic made iPhone keep only the newest of two
   * alerts in its list (PickupChecker 2026-11-20). Never reuse a tag for a different alert.
   */
  tag: string;
  /** ISO time the alert was sent. */
  at: string;
  /** Delivery receipt token, added per device by sendPushToRows (receipt.ts); sw.js posts it back. */
  r?: string;
  /** The quiet companion of a declarative push: sw.js shows it without sound and takes it off again. */
  silent?: boolean;
  data?: {
    /** Public evidence page (https only) for the "See evidence" action on Android / desktop. */
    evidenceUrl?: string;
    /** Test pushes: which device this one should land on. */
    device?: string;
  };
}

/* ------------------------------------------------------------------ declarative Web Push (iOS 18.4+) */

/**
 * Declarative Web Push (WebKit, iOS 18.4+). A classic push is an encrypted message only our service worker can turn
 * into a banner, so iOS has to start the Home Screen app in the background first and gives it ~10 seconds; when the
 * app has not run for a while the push is dropped silently (PickupChecker measured 19 % unconfirmed after a day).
 * A message in the declarative format is shown by iOS itself. It brings no receipt, so mode 2 sends a quiet classic
 * companion after it (same tag, `silent`, its own Topic) that posts the receipt and takes itself off the screen.
 */
export const DECLARATIVE_MAGIC = 8030;
/** Declarative pushes need iOS 18.4; a user agent cannot tell 18.3 from 18.4, so only Safari 26+ gets them. */
export const DECLARATIVE_MIN_SAFARI = 26;
/** The companion is a receipt, not an alert: the push service need not keep it. */
export const COMPANION_TTL_SEC = 60;
/** How long a phone's confirmation stands before a banner brings a companion again (one confirmation a few days suffices). */
export const COMPANION_EVERY_MS = 3 * 24 * 60 * 60 * 1000;

export function safariMajor(ua: string | null | undefined): number {
  const m = /\bVersion\/(\d+)/.exec(ua ?? "");
  return m ? Number(m[1]) : 0;
}

export interface ModeRow {
  platform: string;
  standalone: boolean;
  userAgent?: string | null;
  pushMode?: number | null;
  createdAt?: Date | null;
  lastSentAt?: Date | null;
  lastDeliveredAt?: Date | null;
}

/** Can this device be sent declarative pushes (a Home Screen app on an iPhone or iPad, Safari 26 or later)? */
export function declarativeCapable(row: Pick<ModeRow, "platform" | "standalone" | "userAgent">): boolean {
  return row.platform === "ios" && row.standalone && safariMajor(row.userAgent) >= DECLARATIVE_MIN_SAFARI;
}

/**
 * How this device is sent its pushes: 0 classic, 1 declarative only, 2 declarative + receipt companion.
 * push_subscriptions.push_mode: 0 = automatic, 1 / 2 = forced, 9 = always classic.
 *
 * Automatic is 2 for every capable device. PickupChecker had to move phones over one by one because workers older
 * than its tidy-up release showed the companion as a second banner; every PatronWire worker (public/sw.js) has the
 * tidy-up from its first version, so there is no old worker to wait for. A phone that confirmed nothing for a week
 * is reported as 1; it still gets the receipt companion when one is due (pushMessagesFor), because the companion's
 * receipt is the only way such a phone can ever count as confirming again (otherwise it would stay "quiet" for good
 * and every alert would also go out by email).
 */
export function pushModeFor(row: ModeRow, now: Date = new Date()): 0 | 1 | 2 {
  if (!declarativeCapable(row) || row.pushMode === 9) return 0;
  if (row.pushMode === 1 || row.pushMode === 2) return row.pushMode;
  if (row.createdAt) {
    const signs = { platform: row.platform, createdAt: row.createdAt, lastSentAt: row.lastSentAt ?? null, lastDeliveredAt: row.lastDeliveredAt ?? null };
    if (!phoneConfirms(signs, now)) return 1;
  }
  return 2;
}

/** The same banner as a declarative message: `navigate` must be an absolute URL, `title` non-empty. */
export function declarativeBody(p: PushPayload, origin: string): string {
  return JSON.stringify({
    web_push: DECLARATIVE_MAGIC,
    notification: {
      title: p.title || "PatronWire",
      body: p.body,
      navigate: new URL(p.url, origin).href,
      tag: p.tag,
      silent: false,
      data: { url: p.url, kind: p.kind, v: p.v, at: p.at },
    },
  });
}

export interface PushMessage {
  body: string;
  /** Seconds the push service keeps it; absent = as long as the alert itself. */
  ttlSec?: number;
  /** The quiet receipt companion: one try, and its failure changes nothing. */
  companion?: boolean;
  /** What the Topic header is made from when it is not the banner's tag (the companion's own). */
  topicTag?: string;
}

/** Does this banner bring the receipt companion along? Never a test (the person is looking at the phone). */
export function companionDue(row: Pick<ModeRow, "lastDeliveredAt">, payload: Pick<PushPayload, "kind">, now: Date = new Date()): boolean {
  if (payload.kind === "test") return false;
  const last = row.lastDeliveredAt ? row.lastDeliveredAt.getTime() : null;
  return last === null || now.getTime() - last > COMPANION_EVERY_MS;
}

/**
 * The messages one device gets for one banner, in the order they are sent; the first one is the banner. Declarative
 * devices get the receipt companion when it is due, in automatic mode 1 too (see pushModeFor); only a device forced to
 * banners alone (push_mode = 1) never does.
 */
export function pushMessagesFor(row: ModeRow, payload: PushPayload, receipt: string, origin: string, now: Date = new Date()): PushMessage[] {
  const mode = pushModeFor(row, now);
  const classic = (extra: Partial<PushPayload> = {}) => JSON.stringify({ ...payload, ...extra, r: receipt });
  if (mode === 0) return [{ body: classic() }];
  const banner: PushMessage = { body: declarativeBody(payload, origin) };
  if (row.pushMode === 1 || !companionDue(row, payload, now)) return [banner];
  return [banner, { body: classic({ silent: true }), ttlSec: COMPANION_TTL_SEC, companion: true, topicTag: `${payload.tag}-c` }];
}

/* ------------------------------------------------------------------ PatronWire payloads */

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const t36 = (now: Date) => now.getTime().toString(36);
const httpsOnly = (u: string | null | undefined) => (u && /^https:\/\//i.test(u) ? u.slice(0, 500) : undefined);

export interface MatchPushInput {
  matchId: number;
  title: string;
  /** "Program opened · Matches your rule “AI tools”" */
  kindName: string;
  reason: string;
  evidenceUrl?: string | null;
}

/** One match, one banner: the event title, what kind it is and why it reached you. */
export function matchPayload(m: MatchPushInput, now = new Date()): PushPayload {
  return {
    v: 1,
    kind: "match",
    title: clip(m.title, 110),
    body: clip(`${m.kindName} · ${m.reason}`, 180),
    url: `/dashboard?tab=inbox&m=${m.matchId}&from=push`,
    tag: `m${m.matchId}-${t36(now)}`,
    at: now.toISOString(),
    data: { evidenceUrl: httpsOnly(m.evidenceUrl) },
  };
}

/** Several matches due at once (more than 3, or the hourly cap is close): one banner that counts them. */
export function batchPayload(userId: string, titles: string[], now = new Date()): PushPayload {
  const n = titles.length;
  const head = titles.slice(0, 2).map((t) => clip(t, 60)).join(" · ");
  return {
    v: 1,
    kind: "batch",
    title: `${n} new matches`,
    body: clip(n > 2 ? `${head} · and ${n - 2} more` : head, 180),
    url: "/dashboard?tab=inbox&from=push",
    tag: `b${userTagPart(userId)}-${t36(now)}`,
    at: now.toISOString(),
  };
}

export function digestPayload(userId: string, cadence: "daily" | "weekly", count: number, now = new Date()): PushPayload {
  return {
    v: 1,
    kind: "digest",
    title: `Your ${cadence} digest is ready`,
    body: count === 1 ? "1 new match — tap to see it." : `${count} new matches — tap to see them.`,
    url: "/dashboard?tab=inbox&from=digest",
    tag: `d${userTagPart(userId)}-${t36(now)}`,
    at: now.toISOString(),
  };
}

/** Clock time the user can compare with the moment they pressed the button. */
export function formatSentAt(now: Date): string {
  const hh = String(now.getUTCHours()).padStart(2, "0");
  const mm = String(now.getUTCMinutes()).padStart(2, "0");
  const ss = String(now.getUTCSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss} UTC`;
}

export function testPayload(opts: { device?: string; now?: Date } = {}): PushPayload {
  const now = opts.now ?? new Date();
  const device = opts.device ?? "this device";
  return {
    v: 1,
    kind: "test",
    title: "PatronWire test notification",
    body: clip(`Sent ${formatSentAt(now)} to your ${device}. Alerts will look like this.`, 180),
    url: "/dashboard?tab=settings&from=push",
    tag: `t-${t36(now)}`,
    at: now.toISOString(),
    data: { device },
  };
}

/** A short, tag-safe piece of a user id (Clerk ids are "user_…"). */
function userTagPart(userId: string): string {
  return userId.replace(/^user_/, "").replace(/[^A-Za-z0-9]/g, "").slice(-8);
}
