import type { Metadata } from "next";
import { PendingLink } from "@/components/ui/PendingLink";
import { CONTACT_EMAIL, LEGAL_UPDATED, REFUND_WINDOW_DAYS } from "@/content/site";
import { pageMeta } from "@/lib/seo/meta";
import { ProsePage } from "@/components/public/Prose";

export const revalidate = 86400;

export const metadata: Metadata = pageMeta({
  title: "Terms of service",
  description: "The terms for using PatronWire: accounts, plans and billing, acceptable use of the data, what we promise and what we don't.",
  path: "/terms",
});

export default function TermsPage() {
  return (
    <ProsePage title="Terms of service" eyebrow="Legal" path="/terms" updated={LEGAL_UPDATED} lede={<p>These terms are an agreement between you and PatronWire. By creating an account or using the site you accept them.</p>}>
      <h2 id="service">The service</h2>
      <p>
        PatronWire collects public information about brand sponsorships of creators, organises it into brand, creator, category and program pages, and sends alerts. Public pages are free to read. Some features need an account, and some need a paid plan.
      </p>

      <h2 id="accounts">Your account</h2>
      <ul>
        <li>You must be at least 16 and give a working email address.</li>
        <li>Keep access to your email secure — it is how you sign in. You are responsible for activity on your account.</li>
        <li>One person per account.</li>
      </ul>

      <h2 id="plans">Plans, trials and billing</h2>
      <ul>
        <li>Paid plans are billed in advance, monthly or yearly, through Stripe, and renew automatically until you cancel.</li>
        <li>New accounts get 7 days of Pro features for free, with no card. When the trial ends the account moves to the Free plan unless you choose a paid plan.</li>
        <li>You can cancel at any time from your account; the plan stays active until the end of the period you paid for.</li>
        <li>Your first payment can be refunded within {REFUND_WINDOW_DAYS} days — see the <PendingLink href="/refunds">refund policy</PendingLink>.</li>
        <li>Prices may change; we&apos;ll tell you by email at least 14 days before a change affects your next renewal.</li>
        <li>Taxes are added where required.</li>
      </ul>

      <h2 id="use">Acceptable use</h2>
      <p>You may use PatronWire&apos;s data to research, pitch and work with brands and creators. You may not:</p>
      <ul>
        <li>scrape, bulk-download or resell the data, or use automated tools to access the site beyond normal browsing (exports in your plan are fine for your own use);</li>
        <li>use the data to harass anyone, to send spam, or to build lists of people&apos;s personal contact details;</li>
        <li>present a sponsorship listed here as proof that anyone broke a rule — the data describes public disclosures, nothing more;</li>
        <li>try to get around plan limits, share accounts, or interfere with the service or other users.</li>
      </ul>

      <h2 id="data">About the data</h2>
      <p>
        The data comes from public sources and automated detection. We work hard to make it accurate and link every sponsorship to its source, but it can be incomplete or wrong, and program terms can change without notice. Check the source before you rely on it. See the <PendingLink href="/methodology">methodology</PendingLink> for what we can and can&apos;t see. Creators and brands can ask for corrections or removal through the <PendingLink href="/remove">removal form</PendingLink>.
      </p>
      <p>
        PatronWire is not affiliated with the brands, creators or platforms listed, and listing a brand is not an endorsement. Brand names and logos belong to their owners and are used to identify them.
      </p>

      <h2 id="content">Your content</h2>
      <p>Things you add — outlets, notes, deals, alert rules — stay yours. You let us store and process them to run the service for you.</p>

      <h2 id="ip">Our content</h2>
      <p>The site, its design, and the way the data is compiled and presented belong to PatronWire. Quoting a few facts with a link back to the page is welcome.</p>

      <h2 id="warranty">No guarantees</h2>
      <p>
        PatronWire is provided “as is”. We don&apos;t promise that any brand will sponsor you, that alerts will arrive at a particular time, or that the service will always be available. To the extent the law allows, our total liability to you is limited to the amount you paid us in the 12 months before the claim, and we aren&apos;t liable for indirect or consequential losses. Nothing here limits rights you have under consumer law that can&apos;t be excluded.
      </p>

      <h2 id="ending">Ending</h2>
      <p>
        You can stop using PatronWire at any time. To delete your account, email <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a> from the address you sign in with — we do it within 30 days (there is no self-serve delete button yet). We may suspend or close accounts that break these terms.
      </p>

      <h2 id="changes">Changes</h2>
      <p>We may update these terms. For changes that matter, we&apos;ll update the date above and email members before they take effect. Continuing to use PatronWire after that means you accept them.</p>

      <h2 id="contact">Contact</h2>
      <p>
        Questions about these terms: <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>.
      </p>
    </ProsePage>
  );
}
