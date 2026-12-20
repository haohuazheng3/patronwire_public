import type { Metadata } from "next";
import { PendingLink } from "@/components/ui/PendingLink";
import { CONTACT_EMAIL, LEGAL_UPDATED } from "@/content/site";
import { CHOICE_DAYS } from "@/lib/consent";
import { pageMeta } from "@/lib/seo/meta";
import { ProsePage } from "@/components/public/Prose";

/*
 * Keep in step with what the code does:
 *  - forms: app/api/contact and app/api/remove (the sender's IP address is stored and emailed to the owner);
 *  - retention: lib/intel/retention.ts (every period named under "How long we keep data");
 *  - analytics: components/site/Consent.tsx, components/site/Analytics.tsx, lib/track.ts, lib/consent.ts, and the
 *    AI-crawler report in proxy.ts;
 *  - error reports: app/error.tsx, app/global-error.tsx → app/api/errors;
 *  - third-party requests a page makes: the Clerk script (app/layout.tsx), brand logos (components/public/BrandLogo.tsx);
 *  - processors: package.json (Clerk, Stripe, Resend, web-push) and infra/ (the object store and mail routing).
 */

export const metadata: Metadata = pageMeta({
  title: "Privacy policy",
  description: "What PatronWire collects about members, visitors and the creators and brands in its public data, who processes it, how long we keep it, and your rights.",
  path: "/privacy",
});

const PROCESSORS: [string, string, string | null][] = [
  ["Clerk", "Accounts and sign-in: it emails the one-time sign-in codes, keeps your session, and checks sign-ups for bots. Its script loads on every page.", "https://clerk.com/legal/privacy"],
  ["Stripe", "Payments, subscriptions and invoices. You type card details on Stripe's own pages; we never see or store your card number.", "https://stripe.com/privacy"],
  ["FlowGlance", "Analytics: page views, clicks, scrolling, form input and visit journeys (see “Analytics” below).", "https://flowglance.com"],
  ["Resend", "Sends our own email: alerts, digests, account notices, and the copy of a contact or removal message that goes to the person who answers it.", "https://resend.com/legal/privacy-policy"],
  ["Your browser's push service (Apple, Google, Mozilla or Microsoft)", "Delivers push notifications to your device, if you turn them on. Which one depends on your browser.", null],
  ["Vercel", "Hosts the website and runs its server code.", "https://vercel.com/legal/privacy-policy"],
  ["Neon", "Our database: accounts, alert rules, follows, deals, messages you send us, and the sponsorship data.", "https://neon.com/privacy-policy"],
  ["Cloudflare", "Object storage for the published public data and for browser error reports before they are filed, and email routing for our addresses.", "https://www.cloudflare.com/privacypolicy/"],
];

export default function PrivacyPage() {
  return (
    <ProsePage
      title="Privacy policy"
      eyebrow="Legal"
      path="/privacy"
      updated={LEGAL_UPDATED}
      lede={<p>The short version: we collect what we need to run your account and send your alerts, our analytics tool records how the site is used in detail and can be switched off, we don&apos;t sell personal data, and you can ask us to see, export or delete yours — email <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a> and we answer within 30 days.</p>}
    >
      <h2 id="who">Who we are</h2>
      <p>
        PatronWire (patronwire.com) is an independent product and the controller of the personal data described here. Contact: <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>.
      </p>

      <h2 id="members">If you have an account</h2>
      <ul>
        <li><strong>Account:</strong> your email address, when you signed up and last used the site, and your notification settings (time zone, digest hour, quiet hours). Sign-in uses one-time codes that Clerk emails to you; there is no password.</li>
        <li><strong>Your setup:</strong> the outlets you tell us about (a show, newsletter or channel: its link, name, niche and the audience size you enter), your alert rules, the brands and creators you follow, and the deals you track, with any amounts and notes you add.</li>
        <li><strong>Notifications:</strong> for each device where you turn on push, the subscription your browser gives us (an address at your browser&apos;s push service and its keys), the kind of device and its browser&apos;s user-agent string; and a record of the alerts we sent you.</li>
        <li><strong>Billing:</strong> your plan, its status and renewal date, and your Stripe customer and subscription IDs. Card details and invoices stay with Stripe.</li>
        <li><strong>Usage limits:</strong> counters such as how many brand profiles you viewed this month, to apply your plan&apos;s limits.</li>
      </ul>
      <p>We use this to provide the service you signed up for (contract), to keep it secure and fix problems (legitimate interest), and to meet tax and accounting duties (legal obligation).</p>

      <h2 id="visitors">If you just visit</h2>
      <p>You can read every public page without an account. Even so, a visit involves these parties:</p>
      <ul>
        <li><strong>Hosting.</strong> Our host, Vercel, processes your IP address and browser details to serve pages and protect against abuse.</li>
        <li>
          <strong>Sign-in script on every page.</strong> Our sign-in provider, Clerk, loads a script on every page, also when you are signed out, so the site can tell whether you are signed in and can show the sign-in form without a page load. It comes from clerk.patronwire.com and loads Clerk&apos;s bot-protection script from clerk.com. Clerk receives your IP address and browser details when it loads, and it sets cookies and local-storage entries that are needed for sign-in and for telling people from bots. They are listed in the <PendingLink href="/cookies">cookie policy</PendingLink>.
        </li>
        <li>
          <strong>Brand logos and cover images.</strong> A brand&apos;s logo, and a show&apos;s cover image on a creator page, are loaded straight from the brand&apos;s or show&apos;s own server; we don&apos;t copy them to ours. When a page shows one, your browser asks that server for the image, so that server sees your IP address and browser details, as it would if you opened its website. We tell your browser not to send the address of the page you were on.
        </li>
        <li>
          <strong>Error reports.</strong> If a page crashes in your browser, the page sends us a report: the error message and its technical trace, the address of the page, and your browser&apos;s user-agent string. It carries no cookie or account identifier, and we don&apos;t store your IP address with it (the IP address is only used, in memory, to limit how many reports one address can send).
        </li>
        <li><strong>Your theme.</strong> A light or dark mode choice is stored in your browser only.</li>
        <li><strong>Analytics.</strong> See the next section. Where we ask first, nothing is loaded until you accept.</li>
      </ul>
      <p>
        When an automated AI crawler (not a person) requests a page, we report that request to FlowGlance — the path, the crawler&apos;s user agent and IP address, and a few technical request headers — so we can see which answer engines read the site.
      </p>

      <h2 id="analytics">Analytics (FlowGlance)</h2>
      <p>
        We use one analytics tool, FlowGlance, to understand how people use PatronWire and to find bugs. It is a session-analytics tool: it records much more than page counts. When it runs, it can record:
      </p>
      <ul>
        <li>the pages you open, how long you stay, which sections you see and how far you scroll;</li>
        <li>what you click — the label and link of the button or link;</li>
        <li><strong>what you enter in forms</strong>: the choices you make in menus and checkboxes, and the text you typed when you submit a form — for example a search, a contact message or a note on a deal. FlowGlance&apos;s script skips password, payment-card and one-time-code fields and masks email addresses inside the text;</li>
        <li>short pieces of text you copy, media you play, the name, type and size of files you choose, the content of the page as it was shown to you, and errors in your browser;</li>
        <li>the page you came from, and a random visitor ID kept in your browser, so the pages of one visit — and of later visits from the same browser — can be joined into a journey;</li>
        <li>if you are signed in: your account ID and email address, so a journey can be tied to your account;</li>
        <li>if you buy a plan: the plan, the amount charged and the checkout reference.</li>
      </ul>
      <p>Card details are typed on Stripe&apos;s own pages, where FlowGlance does not run.</p>
      <p>
        <strong>When it runs</strong> depends on where you are, which we work out from your browser&apos;s time zone on your device (no IP lookup). In the EU, the EEA, the UK and Switzerland — and whenever the time zone doesn&apos;t tell us — a banner asks first and FlowGlance loads only after you accept. Everywhere else it loads by default.
      </p>
      <p>
        <strong>How to turn it off:</strong> use “Do not track me” in the footer of any page; the page reloads once and FlowGlance is no longer loaded. A Global Privacy Control signal from your browser counts as “Do not track me” without any click. Your choice is kept in a first-party cookie for {CHOICE_DAYS} days. Details in the <PendingLink href="/cookies">cookie policy</PendingLink>.
      </p>

      <h2 id="forms">Contact and removal forms</h2>
      <p>
        When you send the <PendingLink href="/contact">contact form</PendingLink> or the <PendingLink href="/remove">removal form</PendingLink>, we store what you wrote (your email address, the topic or the page concerned, and your message) together with the <strong>IP address</strong> the form was sent from. A copy, including the IP address, is emailed to the person who answers it. We record the IP address to stop abuse of the forms: it lets us limit how many messages one address can send in an hour and recognise spam. We don&apos;t use it to locate or profile you. How long we keep these is under <a href="#retention">How long we keep data</a>.
      </p>

      <h2 id="email-push">Email and push notifications</h2>
      <ul>
        <li><strong>Sign-in codes</strong> are emailed by Clerk.</li>
        <li><strong>Alerts, digests and account notices</strong> (such as a trial ending) are emailed through Resend, which receives your email address and the content of the message. Every digest and alert email has an unsubscribe link; account and billing email still reaches you.</li>
        <li><strong>Push notifications</strong>, if you turn them on, travel through the push service of your browser&apos;s maker — Apple, Google, Mozilla or Microsoft. The notification is encrypted for your browser, so that service can deliver it but not read it. Turning notifications off on a device deletes that device&apos;s subscription from our database.</li>
        <li><strong>Webhooks</strong> (Studio plan), if you add a webhook address to an alert rule: each alert that rule sends goes to the address you chose — Slack, Discord or any HTTPS endpoint — as the brand, event and evidence link of the alert and the rule&apos;s name. That service then holds it under its own terms. We store the address with the rule and never show it back in full.</li>
        <li><strong>CSV exports</strong> (Pro and Studio) are generated from our public data and your follows when you ask for one, sent to your browser and not kept; we only count how many you made this month.</li>
      </ul>

      <h2 id="payments">Payments</h2>
      <p>
        Paid plans are sold through Stripe. You enter your card and billing details on Stripe&apos;s checkout page; we give Stripe your email address and account ID so the payment can be matched to your account, and Stripe tells us your plan, its status and what was charged. We never see or store your card number.
      </p>

      <h2 id="public-data">Creators and brands in our public data</h2>
      <p>
        PatronWire publishes facts about sponsorships taken from public sources: the name of a show, newsletter or channel, its public link, an audience-size band where a public signal gives one (such as a channel&apos;s public subscriber count), the brand, the date, and a short quote (up to 280 characters) of the public disclosure with a link back. For brands we may show a role address the brand publishes for creators (like partnerships@) to paid members. We never collect personal contact details or private information, and we don&apos;t build profiles of individuals beyond their public work.
      </p>
      <p>
        Our basis is legitimate interest: helping independent creators understand the sponsorship market from information that was published for the public. Creator pages are never indexed by search engines. Any creator can ask us to remove their page or correct an entry through the <PendingLink href="/remove">removal form</PendingLink>; we handle requests within 7 days, and you can object to this processing at any time.
      </p>

      <h2 id="aggregate">Aggregate statistics</h2>
      <p>
        We may publish statistics about the sponsorship market and about how PatronWire is used — for example how many sponsorships we recorded in a month, or how many alerts were sent. These are counts and totals only. They never name or single out a member or a visitor, and we don&apos;t publish a figure that could be traced back to one account.
      </p>

      <h2 id="processors">Processors we use</h2>
      <div className="not-prose overflow-x-auto">
        <table className="table w-full">
          <thead>
            <tr>
              <th scope="col">Service</th>
              <th scope="col">What for</th>
            </tr>
          </thead>
          <tbody>
            {PROCESSORS.map(([name, what, url]) => (
              <tr key={name}>
                <th scope="row" className="align-top font-medium text-ink">
                  {url ? <a href={url} target="_blank" rel="noopener noreferrer" className="underline decoration-line-2 underline-offset-4">{name}</a> : name}
                </th>
                <td className="text-ink-2">{what}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p>Some of these providers process data in the United States. Where required, transfers rely on the providers&apos; standard contractual clauses or equivalent safeguards. We don&apos;t sell personal data, and we don&apos;t share it with advertisers.</p>

      <h2 id="youtube">YouTube API Services</h2>
      <p>
        This section applies once PatronWire connects to YouTube, which it has not yet. When it does, parts of PatronWire will use the YouTube API Services, and by using those parts you agree to be bound by the{" "}
        <a href="https://www.youtube.com/t/terms" target="_blank" rel="noopener noreferrer">YouTube Terms of Service</a>. Google&apos;s handling of data is described in the{" "}
        <a href="https://policies.google.com/privacy" target="_blank" rel="noopener noreferrer">Google Privacy Policy</a>.
      </p>
      <ul>
        <li>We will use the YouTube Data API to read public video and channel information (titles, descriptions, publish dates, paid-promotion labels) to detect disclosed sponsorships.</li>
        <li>If you connect your own YouTube channel, we will only read public information about it to match brands to you. You can revoke our access at any time through Google&apos;s security settings at <a href="https://security.google.com/settings/security/permissions" target="_blank" rel="noopener noreferrer" className="break-all">security.google.com/settings/security/permissions</a>.</li>
        <li>Data from the YouTube API is refreshed or deleted within 30 days, as the YouTube API terms require.</li>
        <li>We will not store cookies on your device for YouTube purposes, and we will not share YouTube data with third parties except our processors listed above.</li>
      </ul>

      <h2 id="retention">How long we keep data</h2>
      <ul>
        <li><strong>Account data</strong> (your email address, setup, rules, follows, deals, push subscriptions): while your account exists. There is no self-serve delete button yet: email <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a> from your account&apos;s address and we delete your account and this data within 30 days, except billing records we must keep for tax law.</li>
        <li><strong>Alerts we sent you:</strong> the delivery record for 180 days; an alert in your inbox for 180 days, unless you saved it.</li>
        <li><strong>Contact messages</strong>, with the IP address: deleted 365 days after we handled the message.</li>
        <li><strong>Removal requests</strong>, with the email address and IP address they came from: kept for as long as we honour the removal, so that the page stays removed. They are not deleted on a schedule; ask us and we delete the email and IP address from a request.</li>
        <li><strong>Form rate-limit counters</strong> (keyed by IP address): they expire after an hour and are deleted within a day of that.</li>
        <li><strong>Browser error reports:</strong> 90 days after the error was last seen.</li>
        <li><strong>Operational logs:</strong> 30 days.</li>
        <li><strong>Analytics:</strong> held by FlowGlance. A deletion request to us also covers the analytics records tied to your account.</li>
        <li><strong>Public sponsorship facts:</strong> while they are accurate and useful, unless removal is requested.</li>
      </ul>

      <h2 id="rights">Your rights (GDPR, UK GDPR, CCPA)</h2>
      <p>
        Depending on where you live, you can ask to access, correct, export or delete your personal data, to restrict or object to processing, and to withdraw consent. California residents can ask what we collect and request deletion; we don&apos;t sell or “share” personal information for cross-context advertising, and we won&apos;t treat you differently for using your rights. Email <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a> — we answer within 30 days. You can change the alert rules, follows and notifications in your dashboard yourself; requests to access, export or delete your personal data go through that address (the CSV export in paid plans is a list of brands, not a copy of your data; there is no self-serve delete yet). You can also complain to your local data protection authority.
      </p>

      <h2 id="security">Security</h2>
      <p>Connections are encrypted (HTTPS), access to production systems is limited to the people who run PatronWire, and we never store passwords (sign-in uses one-time codes).</p>

      <h2 id="children">Children</h2>
      <p>PatronWire is not meant for children under 16, and we don&apos;t knowingly collect their data.</p>

      <h2 id="changes">Changes</h2>
      <p>If we change this policy in a way that matters, we&apos;ll update the date above and tell members by email before it takes effect.</p>
    </ProsePage>
  );
}
