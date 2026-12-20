import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PendingLink } from "@/components/ui/PendingLink";
import { getCreator } from "@/lib/public/data";
import { PUBLIC_DELAY_DAYS } from "@/lib/readmodel/types";
import { absUrl, fitTitle, pageRobots, signInHref } from "@/lib/seo/meta";
import { bandName, categoryName, fmtDate, fmtInt, platformLabel, safeHref } from "@/lib/public/format";
import { Breadcrumbs } from "@/components/public/Breadcrumbs";
import { FollowButton } from "@/components/public/FollowButton";
import { Icon, PlatformIcon } from "@/components/public/Icon";
import { SponsorshipRows } from "@/components/public/SponsorshipRows";
import { Tag } from "@/components/public/Chips";

export const revalidate = 3600;
export const dynamicParams = true;
export async function generateStaticParams() {
  return [];
}

type Props = { params: Promise<{ slug: string }> };

/**
 * Creator pages are never indexed (GDPR: a creator's name is personal data; thin pages; YouTube aggregation
 * rules). They exist so brand pages can link to the evidence, and every one offers removal.
 */
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const p = await getCreator(slug);
  const title = p ? fitTitle([`${p.creator.title} — sponsors`, p.creator.title]) : "Creator not found";
  return {
    title,
    description: p ? `Brands that have sponsored ${p.creator.title}, from public disclosures.` : undefined,
    robots: pageRobots(false),
    alternates: { canonical: `/creators/${slug}` },
  };
}

export default async function CreatorPage({ params }: Props) {
  const { slug } = await params;
  const p = await getCreator(slug);
  if (!p) notFound();
  const c = p.creator;
  const path = `/creators/${c.slug}`;
  const home = safeHref(c.url);

  return (
    <div className="container-site pt-8 sm:pt-10">
      <Breadcrumbs items={[{ name: c.title, path }]} />
      <section className="pane pane-xl mt-4 p-6 sm:p-10">
        <div className="flex flex-col gap-6 md:flex-row md:items-start md:justify-between">
          <div className="flex min-w-0 items-start gap-4">
            {safeHref(c.imageUrl) ? (
              // eslint-disable-next-line @next/next/no-img-element -- plain <img> from the outlet's own host
              <img src={safeHref(c.imageUrl)!} alt={`${c.title} cover art`} width={72} height={72} loading="lazy" referrerPolicy="no-referrer" className="h-[72px] w-[72px] shrink-0 rounded-[20px] object-cover ring-1 ring-line" />
            ) : (
              <span className="grid h-[72px] w-[72px] shrink-0 place-items-center rounded-[20px] bg-fill-2 text-ink-2">
                <PlatformIcon platform={c.platform} size={28} />
              </span>
            )}
            <div className="min-w-0">
              <p className="eyebrow">{platformLabel(c.platform)}</p>
              <h1 className="h1 mt-1 break-words">{c.title}</h1>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <Tag>{bandName(c.audienceBand)}</Tag>
                {c.categories.slice(0, 3).map((x) => (
                  <Tag key={x}>{categoryName(x)}</Tag>
                ))}
                {home && (
                  <a href={home} target="_blank" rel="noopener nofollow" className="inline-flex items-center gap-1 text-sm text-ink-3 hover:text-ink">
                    Visit <Icon name="arrow" size={13} />
                  </a>
                )}
              </div>
            </div>
          </div>
          <FollowButton targetType="creator" slug={c.slug} name={c.title} signInHref={signInHref(path)} primary={false} />
        </div>
        <p className="mt-6 max-w-2xl text-[.95rem] leading-relaxed text-ink-2">
          Brands that sponsored {c.title}, taken from its public disclosures
          {c.sponsorshipsAll > 0 && (
            <>
              {" "}— <span className="num text-ink">{fmtInt(c.sponsorshipsAll)}</span> recorded so far
            </>
          )}
          .
        </p>
      </section>

      <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)]">
        <section className="pane self-start p-5 sm:p-6" aria-labelledby="sponsors">
          <h2 id="sponsors" className="h3">Sponsors</h2>
          {p.sponsors.length > 0 ? (
            <ul className="mt-3 divide-y divide-[var(--line)]">
              {p.sponsors.map((s) => (
                <li key={s.slug}>
                  <PendingLink href={`/brands/${s.slug}`} className="flex items-center justify-between gap-3 py-2.5 hover:text-ink">
                    <span className="min-w-0">
                      <span className="block truncate font-medium text-ink">{s.name}</span>
                      <span className="block truncate text-xs text-ink-3">{s.categories[0] ? categoryName(s.categories[0]) : s.domain} · last {fmtDate(s.lastObservedAt)}</span>
                    </span>
                    <span className="num text-sm text-ink-2">{s.count}×</span>
                  </PendingLink>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-3 text-sm text-ink-3">No sponsor in the public window yet.</p>
          )}
        </section>

        <section className="pane min-w-0 overflow-hidden" aria-labelledby="list">
          <div className="flex flex-wrap items-baseline justify-between gap-2 px-5 pb-2 pt-5 sm:px-6">
            <h2 id="list" className="h3">Sponsorships</h2>
            <span className="text-xs text-ink-3">Newest first · delayed {PUBLIC_DELAY_DAYS} days</span>
          </div>
          {p.freshCount > 0 && (
            <p className="mx-5 mb-2 rounded-[var(--r-md)] bg-fill-1 px-4 py-3 text-sm text-ink-2 ring-1 ring-line sm:mx-6">
              <span className="num font-semibold text-ink">{p.freshCount}</span> newer in the last {PUBLIC_DELAY_DAYS} days.{" "}
              <PendingLink href="/pricing" className="font-medium text-ink underline decoration-line-2 underline-offset-4">Paid plans show them live</PendingLink>.
            </p>
          )}
          {p.sponsorships.length > 0 ? <SponsorshipRows rows={p.sponsorships} show="brand" /> : <p className="px-6 pb-6 text-sm text-ink-3">Nothing in the public window yet.</p>}
        </section>
      </div>

      <section className="pane-2 mt-6 flex flex-col gap-3 p-5 sm:flex-row sm:items-center sm:justify-between sm:p-6">
        <div>
          <p className="font-semibold text-ink">Is this your show?</p>
          <p className="mt-1 text-sm leading-relaxed text-ink-2">
            Creator pages are never indexed by search engines. You can ask us to correct an entry or remove this page — we handle requests within 7 days.
          </p>
        </div>
        <PendingLink href={`/remove?url=${encodeURIComponent(absUrl(path))}`} className="btn btn-ghost shrink-0">
          Request removal
        </PendingLink>
      </section>
    </div>
  );
}
