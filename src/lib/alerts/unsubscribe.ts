/**
 * One-click unsubscribe links (RFC 8058 List-Unsubscribe-Post and the footer link of every alert / digest email).
 * Token = "<user id, base64url>.<HMAC-SHA256, base64url, 32 chars>", keyed by a dedicated secret (UNSUBSCRIBE_SECRET),
 * never by CRON_SECRET or the admin secret: leaking one must not forge the others. It never expires: an old digest's
 * link must still work. It can only switch alert emails off (and the page offers the way back on).
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { env } from "@/lib/env";

/** UNSUBSCRIBE_SECRET (read here until lib/env.ts gains an accessor). "" = links cannot be signed. */
export function unsubscribeSecret(): string {
  return env.unsubscribeSecret();
}

function sign(userId: string, secret: string): string {
  return createHmac("sha256", `pw-unsubscribe:v1:${secret}`).update(userId).digest("base64url").slice(0, 32);
}

export function unsubscribeToken(userId: string, secret = unsubscribeSecret()): string | null {
  if (!secret || !userId) return null;
  return `${Buffer.from(userId, "utf8").toString("base64url")}.${sign(userId, secret)}`;
}

/** The user id a token names, or null when it is malformed or not ours. */
export function readUnsubscribeToken(token: unknown, secret = unsubscribeSecret()): string | null {
  if (typeof token !== "string" || token.length > 300 || !secret) return null;
  const m = /^([A-Za-z0-9_-]{4,200})\.([A-Za-z0-9_-]{32})$/.exec(token);
  if (!m) return null;
  let userId: string;
  try {
    userId = Buffer.from(m[1], "base64url").toString("utf8");
  } catch {
    return null;
  }
  if (!userId || userId.length > 120) return null;
  const want = Buffer.from(sign(userId, secret)), got = Buffer.from(m[2]);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  return userId;
}

export const UNSUBSCRIBE_MAILTO = `mailto:${env.contactEmail()}?subject=unsubscribe`;

export interface UnsubscribeLinks {
  /** The https one-click URL (null without a secret: the footer then points to the settings page). */
  url: string | null;
  /** List-Unsubscribe / List-Unsubscribe-Post headers for this recipient. */
  headers: Record<string, string>;
}

export function unsubscribeLinks(userId: string, site = env.siteUrl()): UnsubscribeLinks {
  const token = unsubscribeToken(userId);
  const url = token ? `${site}/api/me/unsubscribe?token=${encodeURIComponent(token)}` : null;
  const headers: Record<string, string> = url
    ? { "List-Unsubscribe": `<${url}>, <${UNSUBSCRIBE_MAILTO}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" }
    : { "List-Unsubscribe": `<${UNSUBSCRIBE_MAILTO}>` };
  return { url, headers };
}
