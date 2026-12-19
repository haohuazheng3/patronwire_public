import type { Metadata } from "next";
import { PendingLink } from "@/components/ui/PendingLink";
import { CONTACT_EMAIL, LEGAL_UPDATED } from "@/content/site";
import { pageMeta } from "@/lib/seo/meta";
import { ProsePage } from "@/components/public/Prose";

export const revalidate = 86400;

export const metadata: Metadata = pageMeta({
  title: "Privacy policy",
  description: "What PatronWire collects about members, visitors and the creators and brands in its public data, which processors we use, how long we keep it, and your rights under GDPR and CCPA.",
  path: "/privacy",
});

const PROCESSORS: [string, string, string][] = [
  ["Clerk", "Accounts and sign-in (email one-time codes), session cookies.", "https://clerk.com/legal/privacy"],
  ["Stripe", "Payments, invoices and tax. We never see or store your full card number.", "https://stripe.com/privacy"],
  ["FlowGlance", "Product analytics and session insight (see “Analytics” below).", "https://flowglance.com"],
  ["Resend", "Sending alert emails, digests and sign-in related email.", "https://resend.com/legal/privacy-policy"],
  ["Vercel", "Hosting the website and running its server code.", "https://vercel.com/legal/privacy-policy"],
  ["Neon", "Our database (account, alert rules, follows, the sponsorship graph).", "https://neon.com/privacy-policy"],
  ["Cloudflare", "Email routing for our addresses and object storage for the published public pages.", "https://www.cloudflare.com/privacypolicy/"],
];

export default function PrivacyPage() {
  return (
    <ProsePage
      title="Privacy policy"
      eyebrow="Legal"
      path="/privacy"
      updated={LEGAL_UPDATED}
      lede={<p>The short version: we collect what we need to run your account and send your alerts, we use a small set of processors to do it, we don&apos;t sell personal data, and you can ask us to see, export or delete yours — email <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a> and we answer within 30 days.</p>}
    >
      <h2 id="who">Who we are</h2>
      <p>
        PatronWire (patronwire.com) is the controller of the personal data described here. Contact: <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>.
      </p>

      <h2 id="members">If you have an account</h2>
      <ul>
        <li><strong>Account:</strong> your email address, and a name if you add one. Sign-in uses one-time codes sent to your email, handled by Clerk.</li>
        <li><strong>Your setup:</strong> your outlets (the show, newsletter or channel you tell us about), niche, audience size, alert rules, followed brands and creators, and deals you track.</li>
        <li><strong>Notifications:</strong> push subscription endpoints for your devices, and a record of the alerts we sent you.</li>
        <li><strong>Billing:</strong> your plan, Stripe customer and subscription IDs, and invoices. Card details stay with Stripe.</li>
        <li><strong>Usage limits:</strong> counters such as how many brand profiles you viewed this month, to apply your plan&apos;s limits.</li>
      </ul>
      <p>We use this to provide the service you signed up for (contract), to keep it secure and fix problems (legitimate interest), and to meet tax and accounting duties (legal obligation).</p>

      <h2 id="analytics">Analytics (FlowGlance)</h2>
      <p>
        We use FlowGlance to understand how people use PatronWire and to find bugs. When it runs it can capture, in detail: the pages and sections you view, how you interact with forms and what you type into them, text you copy, media you play, files you upload, the content of the page as shown to you, errors in your browser, and — if you are signed in — your account ID and email address, so a session can be tied to your account. Card payments are handled by Stripe.
      </p>
      <p>
        When it runs depends on where you are, which we work out from your browser&apos;s time zone on your device (no IP lookup). In the EU, the EEA, the UK and Switzerland — and whenever the time zone doesn&apos;t tell us — a banner asks first and FlowGlance loads only after you accept. Everywhere else it loads by default and you can switch it off at any time with “Do not track me” in the footer. A Global Privacy Control signal from your browser counts as “Do not track me”. Your choice is kept in a first-party cookie for 180 days. Details in the <PendingLink href="/cookies">cookie policy</PendingLink>.
      </p>

      <h2 id="visitors">If you just visit</h2>
      <p>
        Our hosting provider processes your IP address and browser details to serve pages and protect against abuse. Where we ask first, until you accept — and anywhere after you choose “Do not track me” (or when your browser sends Global Privacy Control) — we load no analytics and set no analytics cookies; your light/dark theme choice is stored in your browser only. When an automated AI crawler (not a person) requests a page, we report that request — path, user agent and IP address — to FlowGlance so we can see which answer engines read the site.
      </p>

      <h2 id="public-data">Creators and brands in our public data</h2>
      <p>
        PatronWire publishes facts about sponsorships taken from public sources: the name of a show, newsletter or channel, its public link, an audience-size band where a public signal gives one (such as a channel&apos;s public subscriber count), the brand, the date, and a short quote (up to 280 characters) of the public disclosure with a link back. For brands we may show a role address the brand publishes for creators (like partnerships@) to paid members. We never collect personal contact details or private information, and we don&apos;t build profiles of individuals beyond their public work.
      </p>
      <p>
        Our basis is legitimate interest: helping independent creators understand the sponsorship market from information that was published for the public. Creator pages are never indexed by search engines. Any creator can ask us to remove their page or correct an entry through the <PendingLink href="/remove">removal form</PendingLink>; we handle requests within 7 days, and you can object to this processing at any time.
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
                  <a href={url} target="_blank" rel="noopener noreferrer" className="underline decoration-line-2 underline-offset-4">{name}</a>
                </th>
                <td className="text-ink-2">{what}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p>Some of these providers process data in the United States. Where required, transfers rely on the providers&apos; standard contractual clauses or equivalent safeguards.</p>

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
        <li>Account data and alert history: while your account exists. There is no self-serve delete button yet: email <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a> from your account&apos;s address and we delete your account and this data within 30 days, except billing records we must keep for tax law.</li>
        <li>Contact and removal messages: as long as needed to handle them and show we did.</li>
        <li>Public sponsorship facts: while they are accurate and useful, unless removal is requested.</li>
      </ul>

      <h2 id="rights">Your rights (GDPR, UK GDPR, CCPA)</h2>
      <p>
        Depending on where you live, you can ask to access, correct, export or delete your personal data, to restrict or object to processing, and to withdraw consent. California residents can ask what we collect and request deletion; we don&apos;t sell or “share” personal information for cross-context advertising, and we won&apos;t treat you differently for using your rights. Email <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a> — we answer within 30 days. You can change the alert rules, follows and notifications in your dashboard yourself; access, export and deletion requests go through that address (there is no self-serve export or delete yet). You can also complain to your local data protection authority.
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
