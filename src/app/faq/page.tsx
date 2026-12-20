import type { Metadata } from "next";
import { PendingLink } from "@/components/ui/PendingLink";
import { GENERAL_FAQ } from "@/content/faq";
import { CONTACT_EMAIL } from "@/content/site";
import { pageMeta } from "@/lib/seo/meta";
import { Breadcrumbs } from "@/components/public/Breadcrumbs";
import { Faq } from "@/components/public/Faq";

export const metadata: Metadata = pageMeta({
  title: "FAQ — what PatronWire is, what it costs and how it works",
  description: "What PatronWire is, who it is for, what it costs, whether it is safe, where the sponsorship data comes from, how alerts work, refunds and removal requests.",
  path: "/faq",
});

export default function FaqPage() {
  return (
    <div className="container-narrow pt-8 sm:pt-10">
      <Breadcrumbs items={[{ name: "FAQ", path: "/faq" }]} />
      <section className="pane pane-xl mt-4 p-6 sm:p-10">
        <p className="eyebrow">FAQ</p>
        <h1 className="h1 mt-2">Questions, answered</h1>
        <p className="lede mt-4">
          The short answers. For the details of how we detect sponsorships, see the <PendingLink href="/methodology" className="underline decoration-line-2 underline-offset-4">methodology</PendingLink>.
        </p>
      </section>
      <div className="mt-6">
        <Faq items={GENERAL_FAQ} title={null} />
      </div>
      <p className="mt-6 px-1 text-sm text-ink-3">
        Something else? Write to <a href={`mailto:${CONTACT_EMAIL}`} className="text-ink-2 underline decoration-line-2 underline-offset-4">{CONTACT_EMAIL}</a> or use the <PendingLink href="/contact" className="text-ink-2 underline decoration-line-2 underline-offset-4">contact form</PendingLink>.
      </p>
    </div>
  );
}
