import type { Metadata } from "next";
import { PendingLink } from "@/components/ui/PendingLink";
import { CONTACT_EMAIL, LEGAL_UPDATED } from "@/content/site";
import { pageMeta } from "@/lib/seo/meta";
import { ProsePage } from "@/components/public/Prose";

export const revalidate = 86400;

/*
 * Keep in step with what the code does: lib/consent.ts (who is asked first, GPC), components/site/Consent.tsx
 * (the pw_consent cookie, 180 days; the footer's "Do not track me"), components/site/Analytics.tsx and lib/track.ts
 * (session storage keys), lib/theme.ts, components/auth/signInState.ts, lib/push/client.ts, components/site/VersionWatch.tsx.
 */

export const metadata: Metadata = pageMeta({
  title: "Cookie policy",
  description:
    "The cookies and browser storage PatronWire uses: Clerk sign-in cookies, your theme and consent choices, and FlowGlance analytics — asked first in the EU, EEA, UK and Switzerland, on by default elsewhere with a one-click opt-out.",
  path: "/cookies",
});

/** [names, where it lives, set by, purpose] */
const ESSENTIAL: [string[], string, string, string][] = [
  [["__session", "__client_uat", "__clerk_*"], "cookies", "Clerk", "Keep you signed in and protect your session."],
  [["pw_consent"], "cookie, 180 days", "PatronWire", "Remembers your analytics choice: “granted” or “declined”. Set only when you choose (Accept, Decline, “Do not track me” or “Turn on”)."],
  [["pw:theme"], "local storage", "PatronWire", "Remembers light or dark mode. Never leaves your browser."],
  [["pw:signin:pending"], "local storage, 10 minutes", "PatronWire", "After we email you a sign-in code: your email address and that a code was sent, so you can come back and enter it. Stays in your browser."],
  [["pw:push:*", "pw-push-off", "pw-push-receipts"], "local storage, cache", "PatronWire", "Only if you turn on notifications: which push subscription this device has, whether you turned it off here, and delivery receipts for pushes that haven't been confirmed to us yet."],
  [["pw_reloaded_to"], "session storage", "PatronWire", "Makes sure an open page reloads at most once when a new version of the site goes live."],
];

export default function CookiesPage() {
  return (
    <ProsePage
      title="Cookie policy"
      eyebrow="Legal"
      path="/cookies"
      updated={LEGAL_UPDATED}
      lede={<p>We keep this list short. Essential storage makes sign-in and the site work; analytics (FlowGlance) is asked for first where the law requires consent, and can be switched off everywhere.</p>}
    >
      <h2 id="essential">Essential</h2>
      <p>These are needed for the site to work, or only remember a choice you made, and don&apos;t need consent.</p>
      <div className="not-prose overflow-x-auto">
        <table className="table w-full">
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">Set by</th>
              <th scope="col">Purpose</th>
            </tr>
          </thead>
          <tbody>
            {ESSENTIAL.map(([names, where, by, purpose]) => (
              <tr key={names[0]}>
                <td>
                  {names.map((n, i) => (
                    <span key={n}>
                      {i > 0 && ", "}
                      <code>{n}</code>
                    </span>
                  ))}{" "}
                  <span className="text-ink-3">({where})</span>
                </td>
                <td>{by}</td>
                <td>{purpose}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2 id="analytics">Analytics (FlowGlance)</h2>
      <p>
        We use <strong>FlowGlance</strong>, our only analytics tool, to understand how the site is used and to find bugs. When it runs it sets its own cookies or local storage to recognise a visit, and captures what the <PendingLink href="/privacy#analytics">privacy policy</PendingLink> describes: pages and sections viewed, how you use forms and what you type into them, copied text, media, uploads, page content, browser errors, and — if you are signed in — your account ID and email address. Two session-storage entries of ours belong to it: <code>pw_fw_identified</code> (links a signed-in visit to your account once per session) and <code>pw_ai_source</code> (notes once per session whether an AI assistant sent you here). They are written in your browser whether or not FlowGlance runs, are cleared when you close the tab, and reach FlowGlance only when it runs.
      </p>
      <p>Whether it runs depends on where you are, which we work out from your browser&apos;s time zone on your device (no IP lookup):</p>
      <ul>
        <li>
          <strong>EU, EEA, UK and Switzerland — and whenever the time zone doesn&apos;t tell us</strong> (for example UTC): a banner asks first. FlowGlance loads only after you press Accept; until then nothing is loaded or queued.
        </li>
        <li>
          <strong>Everywhere else:</strong> FlowGlance loads by default. You can turn it off at any time with <strong>Do not track me</strong> in the footer of every page.
        </li>
        <li>
          <strong>Global Privacy Control:</strong> if your browser sends a GPC signal, we treat it as “Do not track me” and FlowGlance doesn&apos;t load, wherever you are — unless you turn analytics on yourself.
        </li>
      </ul>

      <h2 id="none">What we don&apos;t use</h2>
      <p>No advertising cookies, no cross-site tracking pixels, no data sold to anyone.</p>

      <h2 id="choices">Your choices</h2>
      <p>
        Your choice is stored in the <code>pw_consent</code> cookie for 180 days. To change it, use the footer: <strong>Do not track me</strong> switches analytics off (the page reloads once so the rest of your visit happens without it), and <strong>Analytics off · Turn on</strong> switches it back on. Clearing this site&apos;s data in your browser removes the choice, and where we ask first the banner will ask again. Blocking essential cookies will stop sign-in from working. Questions: <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>.
      </p>
    </ProsePage>
  );
}
