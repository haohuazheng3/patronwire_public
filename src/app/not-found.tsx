import type { Metadata } from "next";
import { PendingLink } from "@/components/ui/PendingLink";
import { Icon } from "@/components/public/Icon";

export const metadata: Metadata = {
  title: "Page not found",
  robots: { index: false, follow: true },
};

export default function NotFound() {
  return (
    <div className="container-narrow py-16 sm:py-24">
      <section className="pane pane-xl p-8 text-center sm:p-12">
        <p className="eyebrow">404</p>
        <h1 className="h1 mt-3">Nothing on the wire here</h1>
        <p className="lede mx-auto mt-4 max-w-md">The page may have moved, or the brand or creator may not be in our public data (yet). Try searching the directory.</p>
        <form action="/brands" method="get" role="search" className="mx-auto mt-8 flex max-w-sm items-center gap-2">
          <label htmlFor="nf-q" className="sr-only">Search brands</label>
          <input id="nf-q" name="q" placeholder="Search a brand" className="input !rounded-full" maxLength={80} autoComplete="off" />
          <button type="submit" className="btn btn-ink" aria-label="Search">
            <Icon name="search" size={16} />
          </button>
        </form>
        <div className="mt-8 flex flex-wrap justify-center gap-3 text-sm">
          <PendingLink href="/" className="btn btn-primary">Home</PendingLink>
          <PendingLink href="/brands" className="btn btn-ghost">Brands</PendingLink>
          <PendingLink href="/feed" className="btn btn-ghost">Live feed</PendingLink>
          <PendingLink href="/programs" className="btn btn-ghost">Programs</PendingLink>
        </div>
      </section>
    </div>
  );
}
