import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PendingLink } from "@/components/ui/PendingLink";
import { getPrograms, validSlug } from "@/lib/public/data";
import { budgetLeftPct, hasConflict, programIndexable, programTerms } from "@/lib/public/programTerms";
import { fmtDate, fmtUsd, hostOf, payHeadline, payModelName, programKindName, safeHref } from "@/lib/public/format";
import { fitTitle, pageMeta, signInHref } from "@/lib/seo/meta";
import { BrandLogo } from "@/components/public/BrandLogo";
import { Breadcrumbs } from "@/components/public/Breadcrumbs";
import { StatusChip, Tag } from "@/components/public/Chips";
import { FollowButton } from "@/components/public/FollowButton";
import { Icon } from "@/components/public/Icon";
import { ProgramCard } from "@/components/public/ProgramCard";
import { ProgramChanges } from "@/components/public/ProgramChanges";

export const revalidate = 3600;
export const dynamicParams = true;
export async function generateStaticParams() {
  return [];
}

type Props = { params: Promise<{ slug: string }> };

async function load(slug: string) {
  if (!validSlug(slug)) return null;
  const index = await getPrograms();
  const program = index?.programs.find((p) => p.slug === slug) ?? null;
  return program && index ? { program, index } : null;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const d = await load(slug);
  if (!d) return { title: "Program not found", robots: { index: false, follow: true } };
  const p = d.program;
  return pageMeta({
    title: fitTitle([
      ...(p.payModel && p.payModel !== "unknown" ? [`${p.title} — ${payModelName(p.payModel).toLowerCase()} terms & how to apply`] : []),
      `${p.title} — terms & how to apply`,
      `${p.title} — how to apply`,
      p.title,
    ]),
    description: `${p.brand.name}'s ${programKindName(p.kind).toLowerCase()}: ${payHeadline(p)}. Every term with its source and the date we checked it${p.status === "open" ? ", and the link to apply" : ""}.`,
    path: `/programs/${p.slug}`,
    indexable: programIndexable(p),
  });
}

export default async function ProgramPage({ params }: Props) {
  const { slug } = await params;
  const d = await load(slug);
  if (!d) notFound();
  const p = d.program;
  const path = `/programs/${p.slug}`;
  const terms = programTerms(p);
  const conflict = hasConflict(p);
  const apply = safeHref(p.applyUrl) ?? safeHref(p.url);
  const page = safeHref(p.url);
  const left = budgetLeftPct(p);
  const others = d.index.programs.filter((x) => x.slug !== p.slug && (x.brand.slug === p.brand.slug || x.categories.some((c) => p.categories.includes(c)))).slice(0, 3);
  const joinable = p.status === "open" || p.status === "waitlist";

  return (
    <div className="container-site pt-8 sm:pt-10">
      <Breadcrumbs items={[{ name: "Programs", path: "/programs" }, { name: p.title, path }]} />
      <section className="pane pane-xl mt-4 p-6 sm:p-10">
        <div className="flex flex-col gap-6 md:flex-row md:items-start md:justify-between">
          <div className="min-w-0">
            <PendingLink href={`/brands/${p.brand.slug}`} className="inline-flex items-center gap-2.5 text-sm text-ink-2 hover:text-ink">
              <BrandLogo name={p.brand.name} domain={p.brand.domain} logoUrl={null} size={28} />
              {p.brand.name}
            </PendingLink>
            <h1 className="h1 mt-3 text-balance">{p.title}</h1>
            <p className="mt-4 text-xl font-semibold text-ink">
              <span className="eyebrow mr-2 align-middle">{payModelName(p.payModel)}</span>
              <span className="align-middle">{payHeadline(p)}</span>
            </p>
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <StatusChip status={p.status} />
              <Tag>{programKindName(p.kind)}</Tag>
              {p.reviewState === "verified" && (
                <Tag title="A person checked these terms against the program's page">
                  <Icon name="check" size={12} /> Verified by a person
                </Tag>
              )}
              {conflict && (
                <span className="chip chip-static !px-2.5 !py-1 !text-[.74rem] text-bad">Sources disagree on some terms</span>
              )}
            </div>
          </div>
          <div className="flex shrink-0 flex-col gap-2 sm:flex-row md:flex-col">
            {apply && joinable ? (
              // Long apply hosts ("Apply on activecampaign.partnerstack.com") wrap inside the pill instead of
              // overflowing it at 390px (.btn is nowrap and unlayered, hence the ! on whitespace-normal).
              <a href={apply} target="_blank" rel="noopener nofollow" className="btn btn-primary btn-lg min-w-0 max-w-full !whitespace-normal text-center wrap-anywhere">
                <span className="min-w-0">{p.status === "waitlist" ? "Join the waitlist" : "Apply on " + (hostOf(apply) || "the brand's site")}</span>
                <Icon name="arrow" size={16} className="shrink-0" />
              </a>
            ) : (
              <span className="btn btn-ghost btn-lg pointer-events-none opacity-70" aria-disabled="true">
                {p.status === "closed" ? "Closed for now" : p.status === "invite_only" ? "Invite only" : "Status unknown"}
              </span>
            )}
            <FollowButton targetType="brand" slug={p.brand.slug} name={p.brand.name} signInHref={signInHref(path)} primary={false} />
          </div>
        </div>
        {p.summary && <p className="lede mt-6 max-w-3xl">{p.summary}</p>}
        <p className="mt-4 text-xs text-ink-3">
          First seen {fmtDate(p.firstSeenAt)}
          {p.lastCheckedAt && <> · Terms checked {fmtDate(p.lastCheckedAt)}</>}
          {p.lastChangedAt && <> · Last change {fmtDate(p.lastChangedAt)}</>}
        </p>
      </section>

      <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-6">
          <section className="pane min-w-0 overflow-hidden" aria-labelledby="terms">
            <div className="px-5 pb-2 pt-5 sm:px-6">
              <h2 id="terms" className="h3">Terms</h2>
              <p className="mt-1 text-xs text-ink-3">As stated by the program, each with the page it came from and when we checked it.</p>
            </div>
            <dl className="divide-y divide-[var(--line)] border-t border-line">
              {terms.map((t) => (
                <div key={t.field} className="grid gap-1 px-5 py-3.5 sm:grid-cols-[11rem_minmax(0,1fr)_auto] sm:items-baseline sm:gap-4 sm:px-6">
                  <dt className="text-sm text-ink-3">{t.label}</dt>
                  <dd className="min-w-0 break-words text-ink">
                    {t.value}
                    {t.source?.conflict && (
                      <span className="ml-2 text-xs text-bad" title="Two sources state different values for this term">conflicting sources</span>
                    )}
                  </dd>
                  <dd className="text-xs text-ink-3">
                    {t.source && safeHref(t.source.url) ? (
                      <a href={safeHref(t.source.url)!} target="_blank" rel="noopener nofollow" className="inline-flex items-center gap-1 hover:text-ink">
                        {hostOf(t.source.url)} <Icon name="arrow" size={11} />
                        <span className="num ml-1">checked {fmtDate(t.source.at)}</span>
                      </a>
                    ) : page ? (
                      <a href={page} target="_blank" rel="noopener nofollow" className="inline-flex items-center gap-1 hover:text-ink">
                        Program page <Icon name="arrow" size={11} />
                        {p.lastCheckedAt && <span className="num ml-1">checked {fmtDate(p.lastCheckedAt)}</span>}
                      </a>
                    ) : null}
                  </dd>
                </div>
              ))}
            </dl>
            {terms.length <= 2 && (
              <p className="px-5 pb-5 text-sm text-ink-3 sm:px-6">The program page doesn&apos;t state more terms than these. We don&apos;t estimate missing ones.</p>
            )}
          </section>

          {p.requirements && (
            <section className="pane p-5 sm:p-6" aria-labelledby="requirements">
              <h2 id="requirements" className="h3">Requirements</h2>
              <p className="mt-3 whitespace-pre-line text-[.95rem] leading-relaxed text-ink-2">{p.requirements}</p>
            </section>
          )}

          <section className="pane p-5 sm:p-6" aria-labelledby="changes">
            <h2 id="changes" className="h3">Change history</h2>
            <div className="mt-3">
              <ProgramChanges slug={p.slug} lastChangedAt={p.lastChangedAt} signInHref={signInHref(path)} />
            </div>
          </section>
        </div>

        <aside className="flex min-w-0 flex-col gap-6">
          {left !== null && (
            <section className="pane p-5 sm:p-6">
              <h2 className="eyebrow">Campaign budget</h2>
              <p className="mt-2 text-sm text-ink-2">
                <span className="num text-2xl text-ink">{fmtUsd(p.budgetRemainingUsd)}</span> left of <span className="num">{fmtUsd(p.budgetTotalUsd)}</span>
              </p>
              <div className="mt-3 h-2 overflow-hidden rounded-full bg-fill-2" role="img" aria-label={`${left}% of the budget left`}>
                <div className="h-full rounded-full bg-ink" style={{ width: `${left}%` }} />
              </div>
              <p className="mt-2 text-xs text-ink-3">As of {fmtDate(p.lastCheckedAt ?? p.firstSeenAt)}. Pay-per-view budgets can run out quickly.</p>
            </section>
          )}
          <section className="pane-2 p-5">
            <p className="text-sm font-semibold text-ink">Get told when it changes</p>
            <p className="mt-1.5 text-sm leading-relaxed text-ink-2">
              Follow {p.brand.name} and PatronWire alerts you when it opens a program, changes its pay, or sponsors a creator.
            </p>
            <PendingLink href={`/brands/${p.brand.slug}`} className="mt-3 inline-flex text-sm font-medium text-ink underline decoration-line-2 underline-offset-4">
              {p.brand.name} sponsorships
            </PendingLink>
          </section>
          {others.length > 0 && (
            <section>
              <h2 className="eyebrow mb-3 px-1">Similar programs</h2>
              <div className="grid gap-3">
                {others.map((x) => (
                  <ProgramCard key={x.slug} program={x} />
                ))}
              </div>
            </section>
          )}
        </aside>
      </div>

      <p className="mt-8 px-1 text-xs leading-relaxed text-ink-3">
        Terms are copied from public pages and can change without notice — always confirm on the program&apos;s own page before you apply.{" "}
        <PendingLink href="/remove" className="underline underline-offset-4">Report an error</PendingLink>
      </p>
    </div>
  );
}
