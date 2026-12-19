import type { Metadata } from "next";
import { PendingLink } from "@/components/ui/PendingLink";
import { PUBLIC_DELAY_DAYS } from "@/lib/readmodel/types";
import { Icon } from "@/components/public/Icon";

/*
 * /brands/<slug> with no published profile (still 404, still noindex). The usual reason is honest and worth saying:
 * a brand first seen inside the public delay has no public profile yet — and alerts, the inbox and paid live rows
 * link here for exactly those brands ("New sponsor"). Members are pointed at their inbox, where the alert's
 * evidence and source link already are. Static: no snapshot read, no database.
 */
export const metadata: Metadata = {
  title: "Brand profile not public yet",
  robots: { index: false, follow: true },
};

export default function BrandNotFound() {
  return (
    <div className="container-narrow py-16 sm:py-24">
      <section className="pane pane-xl p-8 text-center sm:p-12">
        <p className="eyebrow">404 · Brand profile</p>
        <h1 className="h1 mt-3 text-balance">This brand has no public profile yet</h1>
        <p className="lede mx-auto mt-4 max-w-lg">
          A brand gets its public page {PUBLIC_DELAY_DAYS} days after its first sponsorship was published, so one we found this week isn&apos;t here yet. The address may also be mistyped, or the brand isn&apos;t in our data.
        </p>
        <p className="mx-auto mt-3 max-w-lg text-sm leading-relaxed text-ink-2">
          Came from an alert? Your inbox has the sponsorship, its evidence and the source link now.
        </p>
        <div className="mt-8 flex flex-wrap justify-center gap-3 text-sm">
          <PendingLink href="/dashboard?tab=inbox" className="btn btn-primary">Open your inbox</PendingLink>
          <PendingLink href="/brands" className="btn btn-ghost">Browse brands</PendingLink>
          <PendingLink href="/feed" className="btn btn-ghost">Live feed</PendingLink>
        </div>
        <form action="/brands" method="get" role="search" className="mx-auto mt-8 flex max-w-sm items-center gap-2">
          <label htmlFor="bnf-q" className="sr-only">Search brands</label>
          <input id="bnf-q" name="q" placeholder="Search a brand" className="input !rounded-full" maxLength={80} autoComplete="off" />
          <button type="submit" className="btn btn-ink" aria-label="Search">
            <Icon name="search" size={16} />
          </button>
        </form>
      </section>
    </div>
  );
}
