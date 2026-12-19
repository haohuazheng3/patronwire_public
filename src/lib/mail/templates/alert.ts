/**
 * The instant alert email: one match, or several coalesced into one email (the push said "N new matches").
 * Sent when no device got the push, or alongside it for members who want email too (lib/alerts/policy.ts emailPlan).
 */
import type { EmailInput } from "@/lib/mail/send";
import { BRAND, button, emailHtml, esc, link, textFooter, type FooterLinks } from "./layout";
import { itemHtml, itemText, type MailItem } from "./item";

export interface AlertEmailInput {
  to: string;
  items: MailItem[];
  site: string;
  manageUrl: string;
  unsubscribeUrl: string | null;
  unsubscribeHeaders: Record<string, string>;
  /** No device has notifications on: say once that the phone banner exists. */
  suggestPush: boolean;
  /** Unique per send (stops Gmail threading unrelated alerts). */
  ref: string;
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/**
 * An alert email lists at most this many matches in full (the caller orders them best first); the rest are counted
 * with a link to the inbox. A night of quiet hours can release dozens at once, and Gmail clips a message past ~102 KB,
 * folding the footer with the unsubscribe link away.
 */
export const ALERT_MAX_ITEMS = 10;

export function alertSubject(items: MailItem[]): string {
  if (items.length === 1) return clip(items[0].event.title, 120);
  return clip(`${items.length} new matches: ${items[0].event.title} and more`, 120);
}

export function alertEmail(a: AlertEmailInput): EmailInput {
  const n = a.items.length;
  const heading = n === 1 ? a.items[0].event.title : `${n} new matches`;
  const footer: FooterLinks = {
    why: "You get this because one of your PatronWire alert rules or follows matched.",
    manageUrl: a.manageUrl,
    unsubscribeUrl: a.unsubscribeUrl,
  };
  const pushLine = a.suggestPush
    ? `<p style="margin:18px 0 0;font-size:13px;color:#7b756b">Want these on your lock screen the moment we find them? <a href="${esc(`${a.site}/install`)}" style="color:#c63a15">Turn on notifications</a>.</p>`
    : "";
  const intro = n === 1 ? "" : `<p style="margin:0 0 6px">Here is what matched your alerts just now.</p>`;
  const shown = a.items.slice(0, ALERT_MAX_ITEMS);
  const rest = n - shown.length;
  const inboxUrl = `${a.site}/dashboard?tab=inbox&from=email`;
  const restHtml = rest > 0 ? `<div style="margin:6px 0 0;font-size:14px;color:${BRAND.ink2}">+${rest} more in ${link("your inbox", inboxUrl)}.</div>` : "";
  const body = `${intro}${shown.map((it) => itemHtml(it, a.site, { snippet: n <= 3 })).join("")}${restHtml}${button(n === 1 ? "Open in PatronWire" : "Open your inbox", inboxUrl)}${pushLine}`;
  const html = emailHtml({ preheader: n === 1 ? a.items[0].reason : a.items.map((i) => i.event.title).slice(0, 3).join(" · "), eyebrow: n === 1 ? a.items[0].event.kindName : "New matches", heading, body, footer, site: a.site });
  const text = [
    n === 1 ? heading : `${heading} on PatronWire:`,
    "",
    shown.map((it) => itemText(it, a.site)).join("\n\n"),
    rest > 0 ? `\n+${rest} more in your inbox: ${a.site}/dashboard?tab=inbox` : "",
    "",
    `Your inbox: ${a.site}/dashboard?tab=inbox`,
    a.suggestPush ? `Get these as phone notifications: ${a.site}/install` : "",
    "",
    textFooter(footer),
  ].filter((l, i, arr) => l !== "" || arr[i - 1] !== "").join("\n");
  return {
    to: a.to,
    subject: alertSubject(a.items),
    text,
    html,
    kind: n === 1 ? "alert" : "alert_batch",
    headers: { ...a.unsubscribeHeaders, "X-Entity-Ref-ID": a.ref },
  };
}
