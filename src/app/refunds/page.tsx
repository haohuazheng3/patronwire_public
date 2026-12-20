import type { Metadata } from "next";
import { PendingLink } from "@/components/ui/PendingLink";
import { CONTACT_EMAIL, LEGAL_UPDATED, REFUND_WINDOW_DAYS } from "@/content/site";
import { pageMeta } from "@/lib/seo/meta";
import { ProsePage } from "@/components/public/Prose";

export const metadata: Metadata = pageMeta({
  title: "Refund policy",
  description: `Your first PatronWire payment is refundable within ${REFUND_WINDOW_DAYS} days, no questions asked. Cancel any time; your plan runs to the end of the paid period.`,
  path: "/refunds",
});

export default function RefundsPage() {
  return (
    <ProsePage
      title="Refund policy"
      eyebrow="Legal"
      path="/refunds"
      updated={LEGAL_UPDATED}
      lede={<p>If PatronWire isn&apos;t for you, you shouldn&apos;t pay for it. Your first payment is refundable within {REFUND_WINDOW_DAYS} days.</p>}
    >
      <h2 id="first">{REFUND_WINDOW_DAYS}-day refund on your first payment</h2>
      <p>
        If you ask within {REFUND_WINDOW_DAYS} days of your first payment for a plan — monthly or yearly — we refund it in full. No questions asked. A refund ends the plan at once: the subscription is cancelled, it will not renew, and the account moves to the Free plan.
      </p>

      <h2 id="cancel">Cancel any time</h2>
      <p>
        You can cancel from your account&apos;s billing page whenever you like. Your plan stays active until the end of the period you already paid for, then moves to Free. We don&apos;t charge cancellation fees.
      </p>

      <h2 id="renewals">Renewals</h2>
      <p>
        Renewal payments after the first are generally not refunded, but if a renewal surprised you — for example a yearly plan you forgot about — write to us within {REFUND_WINDOW_DAYS} days of the charge and we&apos;ll sort it out fairly.
      </p>

      <h2 id="how">How to ask</h2>
      <p>
        Email <a href={`mailto:${CONTACT_EMAIL}?subject=Refund`}>{CONTACT_EMAIL}</a> from the address on your account, or use the <PendingLink href="/contact">contact form</PendingLink> and choose “Billing”. Refunds go back to the original payment method through Stripe; banks usually show them within 5–10 business days.
      </p>

      <h2 id="rights">Your legal rights</h2>
      <p>This policy adds to any rights you have under consumer law where you live; it doesn&apos;t replace them.</p>
    </ProsePage>
  );
}
