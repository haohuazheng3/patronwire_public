/**
 * Push delivery receipts (from PickupChecker, 2026-11-10). The push service's 201 only says it queued a push; whether
 * the phone got it is unknown. Each push carries a signed token naming the device row, the matches it reports and
 * when it was sent; the service worker posts the token back the moment the push arrives (public/sw.js), and
 * /api/push/receipt records it (notifications.delivered_at, push_subscriptions.last_delivered_at).
 *
 * Token: "<subscription id>.<match ids joined by '-'>.<sent at, ms>.<HMAC-SHA256, base64url, 22 chars>". Signed with
 * a key derived from the VAPID private key, so a receipt can only name pushes we sent. A forged or replayed receipt
 * could at worst mark a push delivered; it can never change who gets alerts.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export interface Receipt { subscriptionId: string; ids: number[]; sentAt: number }

/** Receipts older than this are ignored. */
export const RECEIPT_MAX_AGE_MS = 24 * 3600 * 1000;
/** A receipt this far behind the moment the push arrived was held on the phone (sw.js keeps what it could not post). */
export const RECEIPT_LATE_MS = 15_000;

/**
 * When the phone got the push. A receipt posted at once is timed by our clock. One that waited on the phone carries the
 * arrival time by the phone's clock (`at`, ms): believed when it lies between the send (less a minute of drift) and
 * now and is at least RECEIPT_LATE_MS old; anything else counts as "now".
 */
export function receivedAt(at: unknown, sentAt: number, now: number): { at: number; late: boolean } {
  if (typeof at !== "number" || !Number.isFinite(at)) return { at: now, late: false };
  if (at < sentAt - 60_000 || at > now + 60_000) return { at: now, late: false };
  return now - at >= RECEIPT_LATE_MS ? { at, late: true } : { at: now, late: false };
}

function sign(body: string, key: string): string {
  return createHmac("sha256", `pw-push-receipt:${key}`).update(body).digest("base64url").slice(0, 22);
}

export function receiptToken(subscriptionId: string, ids: number[], sentAt: number, key: string): string {
  const body = `${subscriptionId}.${ids.filter((n) => Number.isInteger(n) && n > 0).slice(0, 50).join("-")}.${Math.floor(sentAt)}`;
  return `${body}.${sign(body, key)}`;
}

/** The receipt a token names, or null when it is malformed, not ours, or too old. */
export function readReceipt(token: unknown, key: string, now = Date.now()): Receipt | null {
  if (typeof token !== "string" || token.length > 800 || !key) return null;
  const m = /^([A-Za-z0-9_-]{1,80})\.((?:\d{1,15})(?:-\d{1,15})*)?\.(\d{10,14})\.([A-Za-z0-9_-]{22})$/.exec(token);
  if (!m) return null;
  const body = `${m[1]}.${m[2] ?? ""}.${m[3]}`;
  const want = Buffer.from(sign(body, key)), got = Buffer.from(m[4]);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  const sentAt = Number(m[3]);
  if (!(sentAt <= now + 5 * 60_000 && now - sentAt <= RECEIPT_MAX_AGE_MS)) return null;
  return { subscriptionId: m[1], ids: m[2] ? m[2].split("-").map(Number).slice(0, 50) : [], sentAt };
}

/**
 * What the quiet companion of a declarative push found on the phone's screen (public/sw.js settleCompanion): banners
 * iOS had shown by itself under the alert's tag before (`b0`) and after (`b1`) the companion, the companion's own
 * entries (`m`), how many it closed (`x`), leftovers of earlier alerts it swept (`s`). null = the phone could not tell.
 */
export interface CompanionSeen { b0: number | null; b1: number | null; m: number | null; x: number; s: number }
export function companionSeen(v: unknown): CompanionSeen | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const n = (x: unknown) => (typeof x === "number" && Number.isInteger(x) && x >= 0 && x <= 99 ? x : null);
  const seen = { b0: n(o.b0), b1: n(o.b1), m: n(o.m), x: n(o.x) ?? 0, s: n(o.s) ?? 0 };
  return seen.b0 === null && seen.b1 === null ? null : seen;
}
