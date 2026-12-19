import type { Metadata } from "next";
import { PendingLink } from "@/components/ui/PendingLink";
import { getFeed } from "@/lib/public/data";
import { PUBLIC_DELAY_DAYS } from "@/lib/readmodel/types";
import { fmtDateTime, fmtInt } from "@/lib/public/format";
import { pageMeta, signInHref } from "@/lib/seo/meta";
import { Breadcrumbs } from "@/components/public/Breadcrumbs";
import { EmptyState } from "@/components/public/EmptyState";
import { LiveFeed } from "@/components/public/LiveFeed";
import { SponsorshipRows } from "@/components/public/SponsorshipRows";

export const revalidate = 3600;

export const metadata: Metadata = pageMeta({
  title: "Live feed — new creator sponsorships as we find them",
  description: `Every sponsorship PatronWire detects across podcasts, newsletters and creator programs, newest first, with the evidence. Public view delayed ${PUBLIC_DELAY_DAYS} days; paid plans see it live.`,
  path: "/feed",
});

export default async function FeedPage() {
  const feed = await getFeed();
  return (
    <div className="container-narrow pt-8 sm:pt-10">
      <Breadcrumbs items={[{ name: "Live feed", path: "/feed" }]} />
      <section className="pane pane-xl mt-4 p-6 sm:p-10">
        <p className="eyebrow flex items-center gap-2">
          <span className="dot dot-live" aria-hidden="true" /> The wire
        </p>
        <h1 className="h1 mt-2 text-balance">
          Every sponsorship, <em className="serif-em">as we find it</em>
        </h1>
        <p className="lede mt-4">
          Brands paying podcasts, newsletters and creators, detected from public disclosures, newest first. This public view runs {PUBLIC_DELAY_DAYS} days behind; paid plans see new sponsorships the hour we find them.
        </p>
        {feed && (
          <p className="mt-4 text-sm text-ink-3">
            Updated {fmtDateTime(feed.meta.generatedAt)}
            {feed.items.length > 0 && <> · <span className="num text-ink-2">{fmtInt(feed.items.length)}</span> most recent shown</>}
          </p>
        )}
      </section>

      {!feed ? (
        <EmptyState kind="first-run" className="mt-6" />
      ) : (
        <section className="pane mt-6 min-w-0 overflow-hidden" aria-label="Sponsorships">
          <LiveFeed freshCount={feed.freshCount} publicBefore={feed.meta.publicBefore} knownIds={feed.items.map((r) => r.id)} signInHref={signInHref("/feed")} />
          {feed.items.length > 0 ? (
            <SponsorshipRows rows={feed.items} show="both" />
          ) : (
            <p className="px-6 py-8 text-sm text-ink-3">No sponsorship in the public window yet. Each one appears here {PUBLIC_DELAY_DAYS} days after the content was published.</p>
          )}
        </section>
      )}
      <p className="mt-6 px-1 text-xs leading-relaxed text-ink-3">
        “Inferred” marks a sponsorship we read from signals such as a tracked sponsor link or a promo code, without a written disclosure we could read — or one we&apos;re less sure about.{" "}
        <PendingLink href="/methodology" className="underline underline-offset-4">How detection works</PendingLink>
      </p>
    </div>
  );
}
