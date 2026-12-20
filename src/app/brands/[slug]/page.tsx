import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PendingLink } from "@/components/ui/PendingLink";
import { getBrand } from "@/lib/public/data";
import { brandFaq, latestPublicSponsorship } from "@/lib/public/brandFaq";
import { AUDIENCE_BANDS, PLATFORMS, SPONSORSHIP_KIND_NAME } from "@/lib/intel/taxonomy";
import { PUBLIC_DELAY_DAYS } from "@/lib/readmodel/types";
import { bandName, categoryName, fmtDate, fmtInt, hostOf, safeHref } from "@/lib/public/format";
import { fitTitle, pageMeta, signInHref } from "@/lib/seo/meta";
import { brandPageLd } from "@/lib/seo/jsonld";
import { BrandAccessProvider } from "@/components/public/BrandAccess";
import { BrandLogo } from "@/components/public/BrandLogo";
import { BrandCard } from "@/components/public/BrandCard";
import { Breadcrumbs } from "@/components/public/Breadcrumbs";
import { BarList, MonthBars } from "@/components/public/Charts";
import { MomentumChip } from "@/components/public/Chips";
import { ContactReveal } from "@/components/public/ContactReveal";
import { Faq } from "@/components/public/Faq";
import { FollowButton } from "@/components/public/FollowButton";
import { FreshGate } from "@/components/public/FreshGate";
import { HistoryGate } from "@/components/public/HistoryGate";
import { Icon, PlatformIcon } from "@/components/public/Icon";
import { JsonLd } from "@/components/public/JsonLd";
import { ProgramCard } from "@/components/public/ProgramCard";
import { SponsorshipRows } from "@/components/public/SponsorshipRows";
import { StatStrip } from "@/components/public/StatStrip";

export const revalidate = 3600;
export const dynamicParams = true;
export async function generateStaticParams() {
  return [];
}

const HTML_ROWS = 10;

type Props = { params: Promise<{ slug: string }> };

function describe(p: NonNullable<Awaited<ReturnType<typeof getBrand>>>): string {
  const b = p.brand;
  const parts: string[] = [];
  if (b.sponsorshipsAll > 0) {
    parts.push(`${b.name} has ${fmtInt(b.sponsorshipsAll)} recorded sponsorship${b.sponsorshipsAll === 1 ? "" : "s"}${b.creators90d > 0 ? `, ${fmtInt(b.creators90d)} creator${b.creators90d === 1 ? "" : "s"} in the last 90 days` : ""}.`);
  } else {
    parts.push(`${b.name} (${b.domain}) and creators.`);
  }
  parts.push("The podcasts and newsletters it paid, with evidence and dates, and its open programs.");
  return parts.join(" ");
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const p = await getBrand(slug);
  if (!p) return { title: "Brand not found", robots: { index: false, follow: true } };
  return pageMeta({
    title: fitTitle([
      `${p.brand.name} sponsorships — podcasts, newsletters & creators`,
      `${p.brand.name} sponsorships — podcasts & newsletters`,
      `${p.brand.name} sponsorships`,
      p.brand.name,
    ]),
    description: describe(p),
    path: `/brands/${p.brand.slug}`,
    indexable: p.indexable,
    ownImage: true,
  });
}

export default async function BrandPage({ params }: Props) {
  const { slug } = await params;
  const p = await getBrand(slug);
  if (!p) notFound();
  const b = p.brand;
  const path = `/brands/${b.slug}`;
  const signIn = signInHref(path);
  const first = p.sponsorships.slice(0, HTML_ROWS);
  const rest = p.sponsorships.length - first.length;
  const capped = p.sponsorships.length >= 60;
  const faq = brandFaq(p);
  const website = safeHref(b.website) ?? `https://${b.domain}`;
  const partner = safeHref(b.partnerUrl);
  const openPrograms = p.programs.filter((x) => x.status !== "closed");
  const monthTotal = p.totals.byMonth.reduce((s, m) => s + m.count, 0);
  const platformItems = PLATFORMS.map((pl) => ({ key: pl.id, label: pl.name, value: p.totals.byPlatform[pl.id] ?? 0 }));
  const bandItems = [...AUDIENCE_BANDS.map((x) => ({ key: x.id, label: x.name, value: p.totals.byBand[x.id] ?? 0 })), { key: "unknown", label: "Unknown size", value: p.totals.byBand.unknown ?? 0 }];
  // byKind counts every public row by kind, including the ones a row labels "Inferred" / "Likely sponsorship"
  // (lib/public/disclosure.ts), so the paid bar must not read as "disclosed paid".
  const kindLabel = (k: string, label: string) => (k === "paid" ? "Paid (disclosed or inferred)" : label);
  const kindItems = Object.entries(SPONSORSHIP_KIND_NAME).map(([k, label]) => ({ key: k, label: kindLabel(k, label), value: p.totals.byKind[k as keyof typeof SPONSORSHIP_KIND_NAME] ?? 0 }));
  // "Last seen sponsoring" is a sponsorship date: from the public rows only (brand.lastSeenAt moves with program changes).
  const lastSponsored = latestPublicSponsorship(p);

  return (
    <BrandAccessProvider slug={b.slug}>
      <div className="container-site pt-8 sm:pt-10">
        <Breadcrumbs items={[{ name: "Brands", path: "/brands" }, { name: b.name, path }]} />

        {/* ------------------------------------------------------------ header */}
        <section className="pane pane-xl mt-4 p-6 sm:p-10">
          <div className="flex flex-col gap-6 md:flex-row md:items-start md:justify-between">
            <div className="flex min-w-0 items-start gap-4 sm:gap-5">
              <BrandLogo name={b.name} domain={b.domain} logoUrl={b.logoUrl} size={72} />
              <div className="min-w-0">
                <p className="eyebrow">Brand profile</p>
                <h1 className="h1 mt-1 break-words">{b.name} <span className="text-ink-3">sponsorships</span></h1>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <MomentumChip momentum={b.momentum} size="md" />
                  {b.categories.map((c) => (
                    <PendingLink key={c} href={`/sponsors/${c}`} className="chip !py-1 !text-[.78rem]">{categoryName(c)}</PendingLink>
                  ))}
                  <a href={website} target="_blank" rel="noopener nofollow" className="inline-flex items-center gap-1 text-sm text-ink-3 hover:text-ink">
                    {hostOf(website) || b.domain} <Icon name="arrow" size={13} />
                  </a>
                </div>
                {b.parent && (
                  <p className="mt-2 text-sm text-ink-3">
                    Part of <PendingLink href={`/brands/${b.parent.slug}`} className="text-ink-2 underline decoration-line-2 underline-offset-4">{b.parent.name}</PendingLink>
                  </p>
                )}
              </div>
            </div>
            <div className="shrink-0">
              <FollowButton targetType="brand" slug={b.slug} name={b.name} signInHref={signIn} />
            </div>
          </div>
          {b.description && <p className="lede mt-6 max-w-3xl">{b.description}</p>}
          <StatStrip
            className="mt-8"
            items={[
              { label: "Last 30 days", value: b.sponsorships30d },
              { label: "Last 90 days", value: b.sponsorships90d },
              { label: "All time", value: b.sponsorshipsAll },
              { label: "Creators · 90 days", value: b.creators90d },
            ]}
          />
          <p className="mt-3 text-xs text-ink-3">
            {lastSponsored ? <>Last seen sponsoring {fmtDate(lastSponsored)} · </> : null}
            First seen {fmtDate(b.firstSeenAt)} · Updated {fmtDate(p.meta.generatedAt)}
          </p>
        </section>

        <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
          {/* ------------------------------------------------------------ main column */}
          <div className="flex min-w-0 flex-col gap-6">
            {monthTotal > 0 && (
              <section className="pane p-5 sm:p-6" aria-labelledby="activity">
                <div className="mb-3 flex items-baseline justify-between gap-3">
                  <h2 id="activity" className="h3">Sponsorships by month</h2>
                  <span className="text-xs text-ink-3">Last 12 months · public window</span>
                </div>
                <MonthBars data={p.totals.byMonth} label={`${b.name} sponsorships by month`} />
              </section>
            )}

            <section className="pane min-w-0 overflow-hidden" aria-labelledby="evidence">
              <div className="flex flex-wrap items-baseline justify-between gap-2 px-5 pb-3 pt-5 sm:px-6">
                <h2 id="evidence" className="h3">Every sponsorship, with the evidence</h2>
                <span className="text-xs text-ink-3">Newest first · public view delayed {PUBLIC_DELAY_DAYS} days</span>
              </div>
              <FreshGate freshCount={p.freshCount} brandName={b.name} signInHref={signIn} />
              {first.length > 0 ? (
                <SponsorshipRows rows={first} show="creator" />
              ) : (
                <p className="px-5 pb-6 text-sm text-ink-3 sm:px-6">
                  No disclosed sponsorship by {b.name} in the public window yet{p.programs.length > 0 ? " — it is listed for its creator program." : "."}
                </p>
              )}
              {rest > 0 && (
                <HistoryGate
                  slug={b.slug}
                  brandName={b.name}
                  shownIds={first.map((r) => r.id)}
                  moreLabel={`${fmtInt(rest)}${capped ? "+" : ""} more sponsorship${rest === 1 && !capped ? "" : "s"}`}
                  signInHref={signIn}
                />
              )}
            </section>

            {p.topCreators.length > 0 && (
              <section className="pane p-5 sm:p-6" aria-labelledby="creators">
                <h2 id="creators" className="h3">Creators {b.name} sponsors most</h2>
                <ul className="mt-4 grid gap-2 sm:grid-cols-2">
                  {p.topCreators.map((c) => (
                    <li key={c.slug}>
                      <PendingLink href={`/creators/${c.slug}`} className="flex items-center gap-3 rounded-[14px] px-2 py-2 hover:bg-fill-1">
                        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-fill-2 text-ink-2">
                          <PlatformIcon platform={c.platform} size={15} />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-medium text-ink">{c.title}</span>
                          <span className="block truncate text-xs text-ink-3">{bandName(c.audienceBand)} · last {fmtDate(c.lastObservedAt)}</span>
                        </span>
                        <span className="num text-sm text-ink-2">{c.count}×</span>
                      </PendingLink>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>

          {/* ------------------------------------------------------------ side column */}
          <aside className="flex min-w-0 flex-col gap-6">
            <section className="pane p-5 sm:p-6" aria-labelledby="pitch">
              <h2 id="pitch" className="h3">Where to pitch</h2>
              <div className="mt-4 space-y-3">
                {partner ? (
                  <a href={partner} target="_blank" rel="noopener nofollow" className="flex items-center justify-between gap-3 rounded-[var(--r-md)] bg-fill-1 px-4 py-3 ring-1 ring-line hover:bg-fill-2">
                    <span className="flex min-w-0 items-center gap-2 text-sm text-ink-2">
                      <Icon name="globe" size={15} />
                      <span className="truncate">Partnerships page · {hostOf(partner)}</span>
                    </span>
                    <Icon name="arrow" size={14} className="shrink-0 text-ink-3" />
                  </a>
                ) : (
                  <p className="text-sm leading-relaxed text-ink-3">We haven&apos;t found a public partnerships page for {b.name} yet.</p>
                )}
                {b.contactEmail && <ContactReveal slug={b.slug} signInHref={signIn} />}
                {openPrograms.length > 0 && (
                  <p className="text-sm text-ink-2">
                    Or apply directly: {b.name} runs {openPrograms.length === 1 ? "an open program" : `${openPrograms.length} open programs`} (below).
                  </p>
                )}
              </div>
              <p className="mt-4 text-xs leading-relaxed text-ink-3">We only list contact routes a brand publishes itself for creators. Never a person&apos;s email.</p>
            </section>

            {p.programs.length > 0 && (
              <section aria-labelledby="programs">
                <h2 id="programs" className="eyebrow mb-3 px-1">Creator programs</h2>
                <div className="grid gap-3">
                  {p.programs.slice(0, 4).map((x) => (
                    <ProgramCard key={x.slug} program={x} showBrand={false} />
                  ))}
                </div>
              </section>
            )}

            {monthTotal > 0 && (
              <section className="pane space-y-6 p-5 sm:p-6" aria-labelledby="breakdown">
                <h2 id="breakdown" className="h3">Breakdown</h2>
                <div>
                  <h3 className="eyebrow mb-3">Platform</h3>
                  <BarList items={platformItems} />
                </div>
                <div>
                  <h3 className="eyebrow mb-3">Creator size</h3>
                  <BarList items={bandItems} />
                </div>
                <div>
                  <h3 className="eyebrow mb-3">Kind</h3>
                  <BarList items={kindItems} />
                </div>
                {p.promoCodes > 0 && (
                  <p className="text-sm text-ink-2">
                    <span className="num text-ink">{fmtInt(p.promoCodes)}</span> distinct promo code{p.promoCodes === 1 ? "" : "s"} seen in disclosures.
                  </p>
                )}
              </section>
            )}

            {p.signalCount > 0 && (
              <section className="pane-2 p-5">
                <p className="flex items-center gap-2 text-sm font-semibold text-ink">
                  <Icon name="spark" size={15} /> {fmtInt(p.signalCount)} spend signal{p.signalCount === 1 ? "" : "s"}
                </p>
                {/* The signals themselves are not on this page (public snapshot: count only). Pro delivers them as
                    "Hiring for creators" alerts — say exactly that, so a Pro member isn't told to buy what they have. */}
                <p className="mt-1.5 text-sm leading-relaxed text-ink-2">
                  Open job posts for creator, influencer or partnerships marketing — a sign {b.name} is about to spend. Pro members get them as alerts: follow {b.name} to hear about the next one.
                </p>
                <PendingLink href="/how-it-works#alerts" className="mt-3 inline-flex text-sm font-medium text-ink underline decoration-line-2 underline-offset-4">How spend-signal alerts work</PendingLink>
              </section>
            )}
          </aside>
        </div>

        {p.related.length > 0 && (
          <section className="mt-10" aria-labelledby="related">
            <h2 id="related" className="h2 mb-4 px-1">Brands like {b.name}</h2>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {p.related.slice(0, 8).map((r) => (
                <BrandCard key={r.slug} brand={r} compact />
              ))}
            </div>
          </section>
        )}

        {faq.length > 0 && (
          <div className="mt-10">
            <Faq items={faq} title={`${b.name} sponsorship FAQ`} />
          </div>
        )}

        <p className="mt-8 px-1 text-xs leading-relaxed text-ink-3">
          Sponsorships are taken from public show notes, newsletter sponsor blocks, sponsor links and promo codes. A sponsorship without the “Inferred” label was disclosed in writing (a sponsor section, “sponsored by”, a sponsor chapter) or labelled paid by the platform; “Inferred” means we read it from signals such as a tracked sponsor link or a promo code, without a written disclosure we could read. We never judge whether anyone complied with disclosure rules.{" "}
          <PendingLink href="/methodology" className="underline underline-offset-4">How we detect sponsorships</PendingLink>
          {" · "}
          <PendingLink href="/remove" className="underline underline-offset-4">Report an error</PendingLink>
          {b.children.length > 0 && (
            <>
              {" · Also: "}
              {b.children.map((c, i) => (
                <span key={c.slug}>
                  {i > 0 && ", "}
                  <PendingLink href={`/brands/${c.slug}`} className="underline underline-offset-4">{c.name}</PendingLink>
                </span>
              ))}
            </>
          )}
        </p>
        <JsonLd
          data={brandPageLd(
            { slug: b.slug, name: b.name, domain: b.domain, website: b.website, logoUrl: b.logoUrl, description: b.description, parentName: b.parent?.name ?? null },
            `${b.name} sponsorships`,
            describe(p),
            p.meta.generatedAt,
          )}
        />
      </div>
    </BrandAccessProvider>
  );
}
