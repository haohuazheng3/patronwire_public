import type { Metadata } from "next";
import { PendingLink } from "@/components/ui/PendingLink";
import { CONTACT_EMAIL } from "@/content/site";
import { pageMeta } from "@/lib/seo/meta";
import { Breadcrumbs } from "@/components/public/Breadcrumbs";
import { ContactForm } from "@/components/public/ContactForm";
import { Icon } from "@/components/public/Icon";

export const revalidate = 86400;

export const metadata: Metadata = pageMeta({
  title: "Contact PatronWire",
  description: `Questions, corrections, partnerships or press: write to ${CONTACT_EMAIL} or use the form. A person reads every message.`,
  path: "/contact",
});

export default function ContactPage() {
  return (
    <div className="container-site pt-8 sm:pt-10">
      <Breadcrumbs items={[{ name: "Contact", path: "/contact" }]} />
      <div className="mt-4 grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]">
        <section className="pane pane-xl p-6 sm:p-10">
          <p className="eyebrow">Contact</p>
          <h1 className="h1 mt-2">Talk to a person</h1>
          <p className="lede mt-4">Questions about the data, your account or billing, a correction, or something you&apos;d like us to track — a person reads every message.</p>
          <a href={`mailto:${CONTACT_EMAIL}`} className="mt-6 inline-flex items-center gap-2 text-lg font-medium text-ink underline decoration-line-2 underline-offset-4">
            <Icon name="mail" size={18} /> {CONTACT_EMAIL}
          </a>
          <ul className="mt-8 space-y-3 text-sm leading-relaxed text-ink-2">
            <li>
              <strong className="text-ink">Remove or correct a page:</strong> the <PendingLink href="/remove" className="underline decoration-line-2 underline-offset-4">removal form</PendingLink> is fastest — handled within 7 days.
            </li>
            <li>
              <strong className="text-ink">Our crawler:</strong> see <PendingLink href="/bot" className="underline decoration-line-2 underline-offset-4">PatronWireBot</PendingLink> for how to limit or block it.
            </li>
            <li>
              <strong className="text-ink">Refunds:</strong> see the <PendingLink href="/refunds" className="underline decoration-line-2 underline-offset-4">refund policy</PendingLink>.
            </li>
          </ul>
        </section>
        <section className="pane p-6 sm:p-8" aria-labelledby="form-title">
          <h2 id="form-title" className="h3">Send a message</h2>
          <div className="mt-4">
            <ContactForm email={CONTACT_EMAIL} />
          </div>
        </section>
      </div>
    </div>
  );
}
