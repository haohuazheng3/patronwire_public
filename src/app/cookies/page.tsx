import type { Metadata } from "next";
import { PendingLink } from "@/components/ui/PendingLink";
import { CONTACT_EMAIL, LEGAL_UPDATED } from "@/content/site";
import { CHOICE_DAYS } from "@/lib/consent";
import { pageMeta } from "@/lib/seo/meta";
import { ProsePage } from "@/components/public/Prose";

/*
 * Keep in step with what the code and the two third-party scripts do:
 *  - ours: lib/consent.ts and components/site/Consent.tsx (pw_consent), lib/theme.ts (pw:theme),
 *    components/auth/signInState.ts (pw:signin:pending), lib/push/client.ts and public/sw.js (pw:push:*, the two
 *    caches), components/site/VersionWatch.tsx (pw_reloaded_to), lib/staleBuild.ts (pw_chunk_retry), components/billing/PurchaseTracked.tsx
 *    (pw_purchases), components/site/Analytics.tsx and lib/track.ts (pw_fw_identified, pw_ai_source);
 *  - Clerk's script (loaded by the root layout on every page): its cookies and local-storage entries;
 *  - FlowGlance's script: _fw_vid, _fw_sid, _fw_la, _fw_ex.
 */

export const metadata: Metadata = pageMeta({
  title: "Cookie policy",
  description: "The cookies and browser storage PatronWire uses: sign-in, your theme and consent choices, and FlowGlance analytics, which you can switch off.",
  path: "/cookies",
});

/** [names, where it lives, set by, purpose] */
type Row = [string[], string, string, string];

const ESSENTIAL: Row[] = [
  [
    ["__client_uat", "__client_uat_*"],
    "cookies",
    "Clerk",
    "Set for every visitor, signed in or not, by the sign-in script that loads on every page. Holds only the time your sign-in state last changed (0 while you are signed out), so the page knows whether to look for a session.",
  ],
  [["__session", "__session_*"], "cookies, while signed in", "Clerk", "Your short-lived session token: keeps you signed in."],
  [
    ["__client"],
    "cookie on clerk.patronwire.com",
    "Clerk",
    "Set when you sign in: identifies your browser to Clerk so your session can be renewed. Clerk's servers may also set a Cloudflare security cookie (_cfuvid) on that address.",
  ],
  [
    ["__clerk_environment", "__clerk_protect_pid", "__clerk_protect_st:*"],
    "local storage",
    "Clerk",
    "Written for every visitor: a cached copy of the sign-in settings, and entries Clerk's bot protection uses to tell people from automated sign-ups.",
  ],
  [["pw_consent"], `cookie, ${CHOICE_DAYS} days`, "PatronWire", "Remembers your analytics choice: “granted” or “declined”. Set only when you choose (Accept, Decline, “Do not track me” or “Turn on”)."],
  [["pw:theme"], "local storage", "PatronWire", "Remembers light or dark mode once you pick one. Never leaves your browser."],
  [["pw:signin:pending"], "local storage, 10 minutes", "PatronWire", "After we email you a sign-in code: your email address, that a code was sent, and the page you were heading to, so you can come back and enter the code. Stays in your browser."],
  [
    ["pw:push:sync", "pw:push:off", "pw:push:signedout", "pw:push:blocked", "pw-push-off", "pw-push-receipts"],
    "local storage and cache storage",
    "PatronWire",
    "Only if you turn on notifications: which push subscription this device has, whether you turned it off here, and delivery receipts for pushes that haven't been confirmed to us yet.",
  ],
  [["pw_reloaded_to", "pw_chunk_retry"], "session storage", "PatronWire", "Make sure an open page reloads at most once when a new version of the site goes live."],
  [["pw_purchases"], "local storage", "PatronWire", "Written on the page you see after a purchase: the reference of that checkout (the last 20 are kept), so reloading the page doesn't count the purchase twice. Never leaves your browser."],
];

const ANALYTICS: Row[] = [
  [["_fw_vid"], "local storage", "FlowGlance", "A random visitor ID, so visits from the same browser can be joined. Stays until you clear the site's data."],
  [["_fw_sid", "_fw_la"], "session storage", "FlowGlance", "The ID of the current visit and the time of your last activity; a new visit starts after 30 minutes of inactivity. Cleared when you close the tab."],
  [["_fw_ex"], "local storage", "FlowGlance", "Marks a browser as left out of analytics. Set only when the site is opened with FlowGlance's exclusion link."],
  [["pw_fw_identified"], "session storage", "PatronWire", "If you are signed in: notes that this visit has been linked to your account, so it is linked once. Cleared when you close the tab."],
  [["pw_ai_source"], "session storage", "PatronWire", "Notes, once per visit, whether an AI assistant sent you here. Cleared when you close the tab."],
];

function StorageTable({ rows }: { rows: Row[] }) {
  return (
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
          {rows.map(([names, where, by, purpose]) => (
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
  );
}

export default function CookiesPage() {
  return (
    <ProsePage
      title="Cookie policy"
      eyebrow="Legal"
      path="/cookies"
      updated={LEGAL_UPDATED}
      lede={<p>This is everything PatronWire and the two scripts it loads keep in your browser. Sign-in storage is set on every visit; analytics (FlowGlance) is asked for first where the law requires consent, and can be switched off everywhere.</p>}
    >
      <h2 id="essential">Sign-in and site functions</h2>
      <p>
        These make sign-in and the site work, or only remember a choice you made, and don&apos;t need consent. The first four rows come from Clerk, our sign-in provider: its script loads on every page, so its cookies and local-storage entries are set even if you never sign in.
      </p>
      <StorageTable rows={ESSENTIAL} />
      <p>
        Paying for a plan happens on Stripe&apos;s own checkout page, where Stripe sets its own cookies under its own policy. Our admin pages, which visitors can&apos;t open, use one more cookie and one local-storage entry of their own.
      </p>

      <h2 id="analytics">Analytics (FlowGlance)</h2>
      <p>
        We use <strong>FlowGlance</strong>, our only analytics tool, to understand how the site is used and to find bugs. It sets no cookies on patronwire.com; it keeps the entries below in your browser&apos;s storage. When it runs it records the pages you open, what you click, how far you scroll and what you enter in forms, and — if you are signed in — your account ID and email address; the <PendingLink href="/privacy#analytics">privacy policy</PendingLink> has the full list. All five entries are written only when analytics runs.
      </p>
      <StorageTable rows={ANALYTICS} />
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
        Your choice is stored in the <code>pw_consent</code> cookie for {CHOICE_DAYS} days. To change it, use the footer: <strong>Do not track me</strong> switches analytics off (the page reloads once so the rest of your visit happens without it), and <strong>Analytics off · Turn on</strong> switches it back on. Switching analytics off stops FlowGlance from loading; the entries it already wrote stay until you clear this site&apos;s data in your browser. Clearing the site&apos;s data also removes your choice, and where we ask first the banner will ask again. Blocking the sign-in cookies will stop sign-in from working. Questions: <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>.
      </p>
    </ProsePage>
  );
}
