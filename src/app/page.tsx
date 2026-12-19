import type { Metadata } from "next";
import { PendingLink } from "@/components/ui/PendingLink";
import { CATEGORY_SENTENCE } from "@/lib/seo/siteLd";
import { pageMeta, signInHref } from "@/lib/seo/meta";
import { getHome } from "@/lib/public/data";
import { buildNotice } from "@/lib/public/notice";
import { categoryName, fmtInt } from "@/lib/public/format";
import { CATEGORIES } from "@/lib/intel/taxonomy";
import { PUBLIC_DELAY_DAYS } from "@/lib/readmodel/types";
import { GENERAL_FAQ } from "@/content/faq";
import { NICHE_AND_SIZE } from "@/content/size";
import { HomeWire } from "@/components/public/HomeWire";
import { StatStrip } from "@/components/public/StatStrip";
import { BrandRow } from "@/components/public/BrandCard";
import { ProgramCard } from "@/components/public/ProgramCard";
import { SponsorshipRows } from "@/components/public/SponsorshipRows";
import { PhoneNotice } from "@/components/public/PhoneNotice";
import { PricingTeaser } from "@/components/public/PricingTeaser";
import { EmptyState } from "@/components/public/EmptyState";
import { SectionHead } from "@/components/public/PageHero";
import { Faq } from "@/components/public/Faq";
import { Icon } from "@/components/public/Icon";

export const revalidate = 3600;

export const metadata: Metadata = pageMeta({
  title: "PatronWire — see which brands sponsor creators like you",
  absoluteTitle: true,
  description:
    `Which brands sponsor podcasts, newsletters and creators like you — with the public evidence — and alerts about ${NICHE_AND_SIZE}. Free plan; paid from $10 a month.`,
  path: "/",
});

const STEPS = [
  {
    n: "01",
    title: "We read the public record",
    body: "Every hour: podcast show notes, newsletter archives, brands' own creator-program pages and pay-per-view campaign listings. Only public sources, each one linked.",
    icon: "search",
  },
  {
    n: "02",
    title: "We connect it into one brand graph",
    body: "The same brand across shows, newsletters and programs — deduplicated by its website — with the evidence snippet, date and source for every sponsorship.",
    icon: "link",
  },
  {
    n: "03",
    title: "You hear about it first",
    body: "Follow brands, or save a rule like “AI tools sponsoring podcasts”. Push to your phone, email as the fallback — the day it happens, not a week later.",
    icon: "bell",
  },
] as const;

export default async function Home() {
  const home = await getHome();
  const notice = buildNotice(home?.recent ?? [], home?.newBrands ?? []);
  const cats = home ? [...home.categories].filter((c) => c.brands > 0).sort((a, b) => b.sponsorships90d - a.sponsorships90d) : [];
  const catList = cats.length > 0 ? cats : CATEGORIES.filter((c) => c.slug !== "other").map((c) => ({ slug: c.slug, brands: 0, sponsorships90d: 0 }));

  return (
    <div className="container-site space-y-6 pt-6 sm:space-y-8 sm:pt-10">
      {/* ------------------------------------------------------------ hero */}
      <section className="pane pane-xl relative overflow-hidden p-6 sm:p-10 lg:p-12">
        <div aria-hidden="true" className="pointer-events-none absolute -right-24 -top-24 h-72 w-72 rounded-full opacity-60 blur-3xl" style={{ background: "radial-gradient(circle, var(--accent-soft), transparent 70%)" }} />
        <div className="relative grid gap-10 lg:grid-cols-[1.25fr_1fr] lg:items-center">
          <div>
            <p className="eyebrow flex items-center gap-2">
              <span className="dot dot-live" aria-hidden="true" /> Sponsorship intelligence for independent creators
            </p>
            <h1 className="display mt-5 text-balance text-[clamp(2.75rem,7vw,5.4rem)]">
              See which brands sponsor <em className="serif-em">creators like you</em>
              <span className="mt-3 block text-[0.52em] leading-[1.08] text-ink-2">— and get alerted the day they start.</span>
            </h1>
            <p className="lede mt-6 max-w-xl">{CATEGORY_SENTENCE}</p>
            <div className="mt-8 flex flex-wrap items-center gap-3">
              <a href={signInHref("/dashboard")} className="btn btn-primary btn-lg">
                Start free
              </a>
              <PendingLink href="/brands" className="btn btn-ghost btn-lg">
                Browse brands
              </PendingLink>
            </div>
            <p className="mt-4 text-sm text-ink-3">Free plan forever · paid plans from $10/month · new accounts get 7 days of Pro, no card</p>
          </div>
          <HomeWire rows={home?.recent ?? []} />
        </div>
        {home && (
          <StatStrip
            className="relative mt-10"
            items={[
              { label: "Brands tracked", value: home.stats.brandsTracked },
              { label: "Sponsorships recorded", value: home.stats.sponsorshipsTracked },
              { label: "In the last 30 days", value: home.stats.sponsorships30d },
              { label: "Open programs", value: home.stats.programsOpen },
            ]}
          />
        )}
      </section>

      {!home && <EmptyState kind="first-run" />}

      {/* ------------------------------------------------------------ live data */}
      {home && (home.recent.length > 0 || home.trending.length > 0) && (
        <section className="grid gap-6 lg:grid-cols-[1.45fr_1fr]">
          <div className="pane min-w-0 overflow-hidden">
            <div className="flex items-end justify-between gap-3 px-5 pb-2 pt-5 sm:px-6">
              <div>
                <p className="eyebrow">Recent sponsorships</p>
                <h2 className="h3 mt-1">Who paid whom, with the evidence</h2>
              </div>
              <PendingLink href="/feed" className="btn btn-quiet btn-sm shrink-0">
                Full feed <Icon name="right" size={14} />
              </PendingLink>
            </div>
            <p className="px-5 text-xs text-ink-3 sm:px-6">Public view, delayed {PUBLIC_DELAY_DAYS} days. Paid plans see new ones the hour we find them.</p>
            {home.recent.length > 0 ? <SponsorshipRows rows={home.recent.slice(0, 5)} show="both" /> : <EmptyState className="m-4" />}
          </div>
          <div className="flex min-w-0 flex-col gap-6">
            <div className="pane p-4 sm:p-5">
              <div className="mb-2 flex items-center justify-between px-2">
                <h2 className="eyebrow">Trending brands · 30 days</h2>
                <PendingLink href="/brands?sort=recent" className="text-xs text-ink-3 hover:text-ink">All brands</PendingLink>
              </div>
              {home.trending.length > 0 ? (
                <div>{home.trending.slice(0, 6).map((b) => <BrandRow key={b.slug} brand={b} metric="30d" />)}</div>
              ) : (
                <p className="px-2 py-3 text-sm text-ink-3">No brand has sponsored anyone in the last 30 days of the public window yet.</p>
              )}
            </div>
            {home.newBrands.length > 0 && (
              <div className="pane p-4 sm:p-5">
                <div className="mb-2 flex items-center justify-between px-2">
                  <h2 className="eyebrow">New sponsors</h2>
                  <PendingLink href="/new-sponsors" className="text-xs text-ink-3 hover:text-ink">Weekly list</PendingLink>
                </div>
                <div>{home.newBrands.slice(0, 5).map((b) => <BrandRow key={b.slug} brand={b} metric="first" />)}</div>
              </div>
            )}
          </div>
        </section>
      )}

      {/* ------------------------------------------------------------ programs */}
      {home && home.programs.length > 0 && (
        <section>
          <SectionHead
            eyebrow="Open programs"
            title={<>Brands that pay creators <em className="serif-em">directly</em></>}
            action={<PendingLink href="/programs" className="btn btn-ghost btn-sm">All programs</PendingLink>}
          />
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {home.programs.slice(0, 6).map((p) => <ProgramCard key={p.slug} program={p} />)}
          </div>
          <p className="mt-3 px-1 text-sm text-ink-3">Pay model first on every card: cash, commission or only credits — at a glance.</p>
        </section>
      )}

      {/* ------------------------------------------------------------ categories */}
      <section>
        <SectionHead eyebrow="By niche" title="Who sponsors in your category" action={<PendingLink href="/sponsors" className="btn btn-ghost btn-sm">All categories</PendingLink>} />
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4">
          {catList.slice(0, 12).map((c) => (
            <PendingLink key={c.slug} href={`/sponsors/${c.slug}`} className="card lift flex flex-col gap-1 p-4">
              <span className="font-medium leading-snug text-ink">{categoryName(c.slug)}</span>
              {c.brands > 0 ? (
                <span className="text-xs text-ink-3">
                  <span className="num">{fmtInt(c.brands)}</span> brand{c.brands === 1 ? "" : "s"}
                  {c.sponsorships90d > 0 && (
                    <>
                      {" · "}
                      <span className="num">{fmtInt(c.sponsorships90d)}</span> in 90 days
                    </>
                  )}
                </span>
              ) : (
                <span className="text-xs text-ink-3">See sponsors</span>
              )}
            </PendingLink>
          ))}
        </div>
      </section>

      <div className="wire mx-6" aria-hidden="true" />

      {/* ------------------------------------------------------------ how it works */}
      <section>
        <SectionHead eyebrow="How it works" title={<>From a show note to your lock screen</>} action={<PendingLink href="/how-it-works" className="btn btn-ghost btn-sm">The details</PendingLink>} />
        <ol className="grid gap-3 md:grid-cols-3">
          {STEPS.map((s) => (
            <li key={s.n} className="pane flex flex-col gap-4 p-6">
              <div className="flex items-center justify-between">
                <span className="num text-sm text-ink-3">{s.n}</span>
                <span className="grid h-10 w-10 place-items-center rounded-full bg-fill-2 text-ink-2">
                  <Icon name={s.icon} size={18} />
                </span>
              </div>
              <h3 className="font-[family-name:var(--font-serif)] text-[1.7rem] leading-tight">{s.title}</h3>
              <p className="text-[.95rem] leading-relaxed text-ink-2">{s.body}</p>
            </li>
          ))}
        </ol>
      </section>

      {/* ------------------------------------------------------------ alerts showcase */}
      <section className="pane pane-xl overflow-hidden p-6 sm:p-10">
        <div className="grid items-center gap-10 md:grid-cols-[1.2fr_1fr]">
          <div>
            <p className="eyebrow">Alerts</p>
            <h2 className="h2 mt-2 text-balance">Be the first pitch in their inbox, not the fortieth.</h2>
            <p className="lede mt-4">
              When a brand starts paying creators in your niche, the first people to pitch get the budget. PatronWire tells you the day it happens.
            </p>
            <ul className="mt-6 space-y-3 text-[.97rem] text-ink-2">
              {[
                "A brand you follow sponsors someone new",
                "A brand in your niche pays a creator under 100k, where a public size signal shows it",
                "A brand opens a paid creator or affiliate program",
                "A brand that never sponsored anyone starts",
              ].map((t) => (
                <li key={t} className="flex gap-3">
                  <span className="mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full text-ok" style={{ background: "var(--ok-soft)" }}>
                    <Icon name="check" size={12} />
                  </span>
                  {t}
                </li>
              ))}
            </ul>
            <p className="mt-6 text-sm text-ink-3">Push notifications on iPhone, Android and desktop through the installable web app, with email as the fallback.</p>
          </div>
          <PhoneNotice
            notice={notice}
            example={notice.example}
            caption={notice.example ? "Example alert — real alerts use real sponsorships." : "Built from a real sponsorship on the public feed. Alerts arrive without the 7-day delay on paid plans."}
          />
        </div>
      </section>

      {/* ------------------------------------------------------------ pricing */}
      <section>
        <SectionHead eyebrow="Pricing" title={<>Start free. Upgrade when it <em className="serif-em">pays for itself</em>.</>} />
        <PricingTeaser />
      </section>

      {/* ------------------------------------------------------------ faq */}
      <section>
        <Faq items={GENERAL_FAQ.slice(0, 4)} withLd={false} title="Questions creators ask first" id="home-faq" />
        <p className="mt-3 px-1 text-sm text-ink-3">
          More in the <PendingLink href="/faq" className="font-medium text-ink underline decoration-line-2 underline-offset-4">FAQ</PendingLink> and the{" "}
          <PendingLink href="/methodology" className="font-medium text-ink underline decoration-line-2 underline-offset-4">methodology</PendingLink>.
        </p>
      </section>

      {/* ------------------------------------------------------------ final cta */}
      <section className="pane pane-xl relative overflow-hidden p-8 text-center sm:p-14">
        <div className="wire absolute inset-x-0 top-0" aria-hidden="true" />
        <h2 className="display text-balance text-[clamp(2.2rem,5vw,3.8rem)]">
          The next brand to sponsor a creator like you <em className="serif-em">is already on the wire.</em>
        </h2>
        <p className="lede mx-auto mt-4 max-w-xl">Free forever for the weekly digest. Paid plans from $10 a month for live data and instant alerts.</p>
        <div className="mt-8 flex flex-wrap justify-center gap-3">
          <a href={signInHref("/dashboard")} className="btn btn-primary btn-lg">Start free</a>
          <PendingLink href="/pricing" className="btn btn-ghost btn-lg">See plans</PendingLink>
        </div>
      </section>
    </div>
  );
}
