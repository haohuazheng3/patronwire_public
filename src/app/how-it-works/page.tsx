import type { Metadata } from "next";
import { PendingLink } from "@/components/ui/PendingLink";
import { EVENT_KINDS } from "@/lib/intel/taxonomy";
import { PLANS } from "@/lib/plans";
import { PUBLIC_DELAY_DAYS } from "@/lib/readmodel/types";
import { historyText } from "@/lib/billing/compare";
import { PUBLIC_EVENT_COPY, SIZE_SOURCES } from "@/content/size";
import { SOURCE_CADENCE, TRIAL_DAYS } from "@/content/site";
import { pageMeta, signInHref } from "@/lib/seo/meta";
import { Breadcrumbs } from "@/components/public/Breadcrumbs";
import { Icon } from "@/components/public/Icon";

export const metadata: Metadata = pageMeta({
  title: "How PatronWire works — from public evidence to an alert on your phone",
  description: "How PatronWire reads public podcast and newsletter feeds and brand program pages, ties each sponsorship to the right brand, and alerts you about your niche.",
  path: "/how-it-works",
});

const STEPS: { icon: "search" | "link" | "bell"; title: string; body: string }[] = [
  {
    icon: "search",
    title: "We read the public record, on a schedule",
    body: `Podcast show notes, newsletter sponsor blocks, brands' own creator and affiliate program pages, pay-per-view campaign listings and creator-marketing job posts. ${SOURCE_CADENCE} Politely, within robots.txt.`,
  },
  {
    icon: "link",
    title: "We tie each mention to the right brand",
    body: "Sponsor links are followed to the brand's real domain, look-alike names are kept apart, sub-brands roll up to their parent. Each sponsorship keeps a short piece of the disclosure and a link to the original.",
  },
  {
    icon: "bell",
    title: "You get told when it matters to you",
    body: "Tell us your niche, or follow brands and competitors. When a brand starts paying creators in your niche, opens a program or changes its pay, you get a push notification or an email. Size matching works where a creator's size is public (see below).",
  },
];

export default function HowItWorksPage() {
  const kinds = EVENT_KINDS.map((e) => ({ ...e, ...PUBLIC_EVENT_COPY[e.id] }));
  const free = kinds.filter((e) => e.minPlan === "free");
  const paid = kinds.filter((e) => e.minPlan !== "free");
  return (
    <div className="container-site pt-8 sm:pt-10">
      <Breadcrumbs items={[{ name: "How it works", path: "/how-it-works" }]} />
      <section className="pane pane-xl mt-4 p-6 sm:p-10">
        <p className="eyebrow">How it works</p>
        <h1 className="h1 mt-2 max-w-3xl text-balance">From a line in the show notes to an alert on your phone</h1>
        <p className="lede mt-4 max-w-2xl">Sponsorship evidence is public but scattered across thousands of feeds and pages. PatronWire collects it, cleans it up, and points you at the brands worth pitching.</p>
      </section>

      <ol className="mt-6 grid gap-4 md:grid-cols-3">
        {STEPS.map((s, i) => (
          <li key={s.title} className="pane flex flex-col gap-3 p-6">
            <span className="flex items-center gap-3">
              <span className="grid h-10 w-10 place-items-center rounded-full bg-fill-2 text-ink">
                <Icon name={s.icon} size={18} />
              </span>
              <span className="num text-sm text-ink-3">0{i + 1}</span>
            </span>
            <h2 className="h3">{s.title}</h2>
            <p className="text-[.95rem] leading-relaxed text-ink-2">{s.body}</p>
          </li>
        ))}
      </ol>

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <section className="pane p-6 sm:p-8" aria-labelledby="alerts">
          <h2 id="alerts" className="h3">What you can be alerted about</h2>
          <p className="mt-2 text-sm text-ink-3">On every plan:</p>
          <ul className="mt-2 space-y-2.5">
            {free.map((e) => (
              <li key={e.id} className="text-sm leading-relaxed text-ink-2">
                <strong className="text-ink">{e.name}.</strong> {e.describe}
              </li>
            ))}
          </ul>
          <p className="mt-4 text-sm leading-relaxed text-ink-3">{SIZE_SOURCES}</p>
          <p className="mt-5 text-sm text-ink-3">On paid plans:</p>
          <ul className="mt-2 space-y-2.5">
            {paid.map((e) => (
              <li key={e.id} className="text-sm leading-relaxed text-ink-2">
                <strong className="text-ink">{e.name}</strong> <span className="text-ink-3">({PLANS[e.minPlan].name}+)</span>. {e.describe}
              </li>
            ))}
          </ul>
        </section>
        <section className="flex flex-col gap-6">
          <div className="pane p-6 sm:p-8">
            <h2 className="h3">Public pages vs. your account</h2>
            <p className="mt-3 text-[.95rem] leading-relaxed text-ink-2">
              Everyone can browse brand pages, categories, programs and the feed. The public view runs {PUBLIC_DELAY_DAYS} days behind. A paid plan removes the delay, opens a brand&apos;s sponsorship history — {historyText(PLANS.scout.limits.historyDays)} on {PLANS.scout.name}, {historyText(PLANS.pro.limits.historyDays)} on {PLANS.pro.name}, {historyText(PLANS.studio.limits.historyDays).toLowerCase()} on {PLANS.studio.name} — and the brand&apos;s partnership contact, and turns on instant alerts.
            </p>
          </div>
          <div className="pane p-6 sm:p-8">
            <h2 className="h3">Where alerts arrive</h2>
            <p className="mt-3 text-[.95rem] leading-relaxed text-ink-2">
              As push notifications (install PatronWire to your home screen, no app store needed), with email as the backup and a digest on your schedule.
            </p>
          </div>
          <div className="pane p-6 sm:p-8">
            <h2 className="h3">How fresh the data is</h2>
            <p className="mt-3 text-[.95rem] leading-relaxed text-ink-2">
              {SOURCE_CADENCE} Within the hourly runs a feed is re-read as often as it publishes — every few hours for a daily show, about once a day for a weekly one — so a new sponsorship reaches us hours after it is published, not minutes. Alerts go out in the same hourly run that finds it.{" "}
              <PendingLink href="/methodology#cadence" className="font-medium text-ink underline decoration-line-2 underline-offset-4">The schedule for each source</PendingLink>
            </p>
          </div>
          <div className="pane-2 flex flex-col items-start gap-3 p-6 sm:p-8">
            <p className="font-semibold text-ink">Try it with your niche</p>
            <p className="text-sm text-ink-2">Free plan forever; new accounts get {TRIAL_DAYS} days of Pro, no card.</p>
            <div className="flex flex-wrap gap-2">
              <a href={signInHref("/dashboard")} className="btn btn-primary">Start free</a>
              <PendingLink href="/methodology" className="btn btn-ghost">Read the methodology</PendingLink>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
