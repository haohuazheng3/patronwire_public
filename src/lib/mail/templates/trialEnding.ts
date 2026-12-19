/**
 * "Your Pro trial ends tomorrow": sent once, about 24 hours before the reverse trial (or a complimentary Pro period)
 * ends, to members without a paid plan. Says plainly what they keep on Free (lib/plans.ts, the single source).
 */
import type { EmailInput } from "@/lib/mail/send";
import { PLANS } from "@/lib/plans";
import { BRAND, button, emailHtml, esc, textFooter, type FooterLinks } from "./layout";

export interface TrialEndingInput {
  to: string;
  endsAt: Date;
  /** The 7-day reverse trial (true) or Pro granted by hand (false): the wording differs. */
  isTrial: boolean;
  site: string;
  manageUrl: string;
  unsubscribeUrl: string | null;
  unsubscribeHeaders: Record<string, string>;
}

export function trialEndingEmail(t: TrialEndingInput): EmailInput {
  const what = t.isTrial ? "Pro trial" : "complimentary Pro access";
  const when = t.endsAt.toLocaleString("en-US", { weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "UTC", timeZoneName: "short" });
  const free = PLANS.free;
  const pro = PLANS.pro;
  const footer: FooterLinks = { why: "You get this because your PatronWire account is on a Pro trial.", manageUrl: t.manageUrl, unsubscribeUrl: t.unsubscribeUrl };
  const keep = free.highlights.map((h) => `<li style="margin:4px 0">${esc(h)}</li>`).join("");
  const body = `<p style="margin:0">Your ${esc(what)} ends on ${esc(when)}. Nothing is charged: we never asked for a card. Your account moves to the Free plan by itself.</p>
<p style="margin:16px 0 4px;font-weight:600;color:${BRAND.ink}">What you keep on Free</p>
<ul style="margin:0;padding-left:20px">${keep}</ul>
<p style="margin:16px 0 0">Your rules, follows and deals stay saved. If you have more rules or follows than Free allows, the oldest ones keep working and the rest pause until you upgrade — nothing is deleted.</p>
<p style="margin:16px 0 0">To keep instant alerts on every rule, Pro is $${pro.monthly} a month or $${pro.yearly} a year. Scout ($${PLANS.scout.monthly}/month) keeps the live feed and instant alerts for the brands you follow.</p>
${button("See plans", `${t.site}/pricing?from=trial`)}`;
  const html = emailHtml({ preheader: `Your ${what} ends tomorrow — here is what you keep on Free.`, eyebrow: "Your plan", heading: `Your ${what} ends tomorrow`, body, footer, site: t.site });
  const text = [
    `Your ${what} ends on ${when}. Nothing is charged: we never asked for a card. Your account moves to the Free plan by itself.`,
    "",
    "What you keep on Free:",
    ...free.highlights.map((h) => `- ${h}`),
    "",
    "Your rules, follows and deals stay saved. If you have more rules or follows than Free allows, the oldest ones keep working and the rest pause until you upgrade — nothing is deleted.",
    "",
    `To keep instant alerts on every rule, Pro is $${pro.monthly} a month or $${pro.yearly} a year. Scout ($${PLANS.scout.monthly}/month) keeps the live feed and instant alerts for the brands you follow.`,
    `See plans: ${t.site}/pricing?from=trial`,
    "",
    textFooter(footer),
  ].join("\n");
  return { to: t.to, subject: `Your ${what} ends tomorrow`, text, html, kind: "trial_ending", headers: t.unsubscribeHeaders };
}
