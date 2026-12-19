import type { Metadata } from "next";
import { PendingLink } from "@/components/ui/PendingLink";
import { CONTACT_EMAIL } from "@/content/site";
import { pageMeta } from "@/lib/seo/meta";
import { Breadcrumbs } from "@/components/public/Breadcrumbs";
import { RemoveForm } from "@/components/public/RemoveForm";

export const revalidate = 86400;

export const metadata: Metadata = pageMeta({
  title: "Remove or correct a page",
  description: "Creators and brands can ask PatronWire to remove or correct a page or a sponsorship entry. We handle every request within 7 days.",
  path: "/remove",
});

export default function RemovePage() {
  return (
    <div className="container-site pt-8 sm:pt-10">
      <Breadcrumbs items={[{ name: "Remove or correct", path: "/remove" }]} />
      <div className="mt-4 grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]">
        <section className="pane pane-xl p-6 sm:p-10">
          <p className="eyebrow">Removal &amp; corrections</p>
          <h1 className="h1 mt-2">Remove or correct a page</h1>
          <p className="lede mt-4">If a page about you or your company is wrong, or you&apos;d rather not be listed, tell us here. We handle every request within 7 days.</p>
          <ul className="mt-8 space-y-3 text-sm leading-relaxed text-ink-2">
            <li><strong className="text-ink">Creators:</strong> we remove your creator page and stop showing your name on brand pages. Creator pages are already hidden from search engines.</li>
            <li><strong className="text-ink">Brands:</strong> we correct wrong entries (a mismatched brand, an ended program, outdated terms). Accurate records of public sponsorships stay, with their sources.</li>
            <li><strong className="text-ink">Verification:</strong> we may email you to confirm you speak for the show or company — please use an address connected to it.</li>
          </ul>
          <p className="mt-6 text-sm text-ink-3">
            Prefer email? <a href={`mailto:${CONTACT_EMAIL}?subject=Removal%20request`} className="text-ink-2 underline decoration-line-2 underline-offset-4">{CONTACT_EMAIL}</a> · <PendingLink href="/privacy" className="underline decoration-line-2 underline-offset-4">Privacy policy</PendingLink>
          </p>
        </section>
        <section className="pane p-6 sm:p-8" aria-labelledby="remove-form">
          <h2 id="remove-form" className="h3">Your request</h2>
          <div className="mt-4">
            <RemoveForm email={CONTACT_EMAIL} />
          </div>
        </section>
      </div>
    </div>
  );
}
