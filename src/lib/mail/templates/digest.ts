/**
 * The daily / weekly digest email. Free members see the first FREE_FULL_ITEMS matches in full and an honest count of
 * the rest ("+N more — upgrade to see them now"); each of those unlocks in their inbox a feed-delay after it was found.
 * Carries List-Unsubscribe + List-Unsubscribe-Post (one-click) headers, as Gmail and Yahoo require for bulk mail.
 */
import type { EmailInput } from "@/lib/mail/send";
import { BRAND, button, emailHtml, esc, link, textFooter, type FooterLinks } from "./layout";
import { itemHtml, itemText, type MailItem } from "./item";

export const FREE_FULL_ITEMS = 3;
/** A digest lists at most this many matches in full; the rest are counted with a link to the inbox. */
export const DIGEST_MAX_ITEMS = 25;

export interface DigestEmailInput {
  to: string;
  /** Both when a Monday's daily and weekly digests go out together in one email. */
  cadence: "daily" | "weekly";
  /** Best first (lib/alerts/policy.ts matchScore). */
  items: MailItem[];
  free: boolean;
  /** Free plan: days until a digest-bound match unlocks in the inbox. */
  feedDelayDays: number;
  site: string;
  manageUrl: string;
  unsubscribeUrl: string | null;
  unsubscribeHeaders: Record<string, string>;
  ref: string;
}

export function digestSubject(cadence: "daily" | "weekly", count: number): string {
  const what = count === 1 ? "1 new match" : `${count} new matches`;
  return `Your ${cadence} PatronWire digest: ${what}`;
}

export function digestEmail(d: DigestEmailInput): EmailInput {
  const total = d.items.length;
  const fullCount = d.free ? Math.min(FREE_FULL_ITEMS, total) : Math.min(DIGEST_MAX_ITEMS, total);
  const shown = d.items.slice(0, fullCount);
  const rest = total - fullCount;
  const footer: FooterLinks = {
    why: `You get this ${d.cadence} digest because your PatronWire alert rules or follows matched.`,
    manageUrl: d.manageUrl,
    unsubscribeUrl: d.unsubscribeUrl,
  };
  const heading = total === 1 ? "1 new match" : `${total} new matches`;
  const period = d.cadence === "daily" ? "since your last digest" : "this week";

  let restHtml = "";
  let restText = "";
  if (rest > 0 && d.free) {
    restHtml = `<div style="margin:6px 0 0;padding:16px;border-radius:16px;background:${BRAND.field};font-size:14px;color:${BRAND.ink2}"><strong style="color:${BRAND.ink}">+${rest} more ${rest === 1 ? "match" : "matches"}</strong> — ${link("upgrade to see them now", `${d.site}/pricing?from=digest`)}. On the Free plan each one unlocks in your inbox ${d.feedDelayDays} days after we find it.</div>`;
    restText = `+${rest} more ${rest === 1 ? "match" : "matches"} — upgrade to see them now: ${d.site}/pricing?from=digest\nOn the Free plan each one unlocks in your inbox ${d.feedDelayDays} days after we find it.`;
  } else if (rest > 0) {
    restHtml = `<div style="margin:6px 0 0;font-size:14px;color:${BRAND.ink2}">+${rest} more in ${link("your inbox", `${d.site}/dashboard?tab=inbox&from=digest`)}.</div>`;
    restText = `+${rest} more in your inbox: ${d.site}/dashboard?tab=inbox`;
  }

  const body = `<p style="margin:0 0 6px">Here is what matched your alerts ${esc(period)}.</p>${shown.map((it) => itemHtml(it, d.site)).join("")}${restHtml}${button("Open your inbox", `${d.site}/dashboard?tab=inbox&from=digest`)}`;
  const html = emailHtml({
    preheader: shown.map((i) => i.event.title).slice(0, 3).join(" · "),
    eyebrow: d.cadence === "daily" ? "Daily digest" : "Weekly digest",
    heading,
    body,
    footer,
    site: d.site,
  });
  const text = [
    `Your ${d.cadence} PatronWire digest — ${heading} ${period}.`,
    "",
    shown.map((it) => itemText(it, d.site)).join("\n\n"),
    restText ? `\n${restText}` : "",
    "",
    `Your inbox: ${d.site}/dashboard?tab=inbox`,
    "",
    textFooter(footer),
  ].join("\n");
  return {
    to: d.to,
    subject: digestSubject(d.cadence, total),
    text,
    html,
    kind: `digest_${d.cadence}`,
    headers: { ...d.unsubscribeHeaders, "X-Entity-Ref-ID": d.ref },
  };
}
