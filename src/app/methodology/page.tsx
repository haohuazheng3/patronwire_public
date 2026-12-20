import type { Metadata } from "next";
import { PendingLink } from "@/components/ui/PendingLink";
import { AUDIENCE_BANDS, CONFIDENCE, SPONSORSHIP_KIND_NAME } from "@/lib/intel/taxonomy";
import { PUBLIC_DELAY_DAYS } from "@/lib/readmodel/types";
import { CONTENT_UPDATED, SOURCE_CADENCE, SOURCE_SUMMARY } from "@/content/site";
import { SIZE_SOURCES } from "@/content/size";
import { pageMeta } from "@/lib/seo/meta";
import { ProsePage } from "@/components/public/Prose";

export const metadata: Metadata = pageMeta({
  title: "Methodology — how PatronWire detects creator sponsorships",
  description: `What counts as a sponsorship, which public sources we read and how often, the score needed to publish, the ${PUBLIC_DELAY_DAYS}-day public delay, and what we can't see.`,
  path: "/methodology",
});

const KIND_HELP: Record<string, string> = {
  paid: "The creator says the brand paid for it: “sponsored by”, “thanks to our sponsor”, “brought to you by”, a sponsor section in the show notes.",
  affiliate: "An affiliate link or code is disclosed (the creator earns per sale).",
  gifted: "The creator discloses a free product or service.",
  program: "The creator is in the brand's public creator or ambassador program.",
  declared: "The platform itself labels the placement as paid (for example a paid-partnership label from an official API).",
};

export default function MethodologyPage() {
  return (
    <ProsePage
      title="How we detect sponsorships"
      eyebrow="Methodology"
      path="/methodology"
      updated={CONTENT_UPDATED}
      lede={<p>PatronWire only records what creators and brands publish themselves. Every sponsorship links to the public page it came from, so you can check it.</p>}
      aside={
        <nav aria-label="On this page" className="pane p-5 text-sm">
          <p className="eyebrow mb-2">On this page</p>
          <ul className="space-y-1.5 text-ink-2">
            <li><a href="#what-counts" className="hover:text-ink">What counts</a></li>
            <li><a href="#sources" className="hover:text-ink">Sources and terms</a></li>
            <li><a href="#cadence" className="hover:text-ink">How often we read them</a></li>
            <li><a href="#confidence" className="hover:text-ink">Confidence</a></li>
            <li><a href="#delay" className="hover:text-ink">The {PUBLIC_DELAY_DAYS}-day public window</a></li>
            <li><a href="#sizes" className="hover:text-ink">Creator sizes</a></li>
            <li><a href="#programs" className="hover:text-ink">Program terms</a></li>
            <li><a href="#limits" className="hover:text-ink">What we can&apos;t see</a></li>
            <li><a href="#youtube" className="hover:text-ink">YouTube</a></li>
            <li><a href="#corrections" className="hover:text-ink">Corrections</a></li>
          </ul>
        </nav>
      }
    >
      <h2 id="what-counts">What counts as a sponsorship</h2>
      <p>
        A sponsorship is one brand appearing in one piece of content (an episode, an issue, a post) with a disclosure or a sponsor signal. We record the brand, the creator, the date, the kind, and up to 280 characters of the disclosure as evidence, with a link to the original. We never store the full page.
      </p>
      <ul>
        {(Object.keys(SPONSORSHIP_KIND_NAME) as (keyof typeof SPONSORSHIP_KIND_NAME)[]).map((k) => (
          <li key={k}>
            <strong>{SPONSORSHIP_KIND_NAME[k]}.</strong> {KIND_HELP[k]}
          </li>
        ))}
      </ul>
      <p>
        The same brand in several episodes of one show is several sponsorships. The same company under different names or domains is merged into one brand (with its sub-brands listed on the parent&apos;s page). Brands are matched by their website domain first, so look-alike names don&apos;t get mixed up.
      </p>
      <p>
        We describe what was disclosed. A sponsorship counts as disclosed when the creator wrote it down — a sponsor section (“Sponsors:”, “Presented by”), a phrase like “sponsored by”, a sponsor named in the title or a sponsor chapter, an affiliate disclosure — or the platform itself labels it paid. Anything else is labelled “inferred”, whatever its score: we believe it is sponsored from the signals (a tracked sponsor link, a promo code), but the creator didn&apos;t write a disclosure we could read. Detections below the public score are labelled “inferred” too, and an inferred paid sponsorship shows as “Likely sponsorship”. We never judge whether anyone followed disclosure rules.
      </p>

      <h2 id="sources">Sources and the terms we read them on</h2>
      <p>All sources are public. We identify ourselves as <PendingLink href="/bot">PatronWireBot</PendingLink>, follow robots.txt, fetch one page at a time per site with at least a second between requests, and back off when a site asks us to.</p>
      <ul>
        {SOURCE_SUMMARY.map((s) => (
          <li key={s.name}>
            <strong>{s.name}.</strong> {s.what} <em>{s.terms}</em>
          </li>
        ))}
      </ul>
      <p>
        We do not use private data, logged-in pages, scraped social networks, or third-party data brokers. We never collect personal contact details; the only emails we show are role addresses a brand publishes for creators (like partnerships@), and only to paid members.
      </p>

      <h2 id="cadence">How often we read each source</h2>
      <p>
        Not everything is read every hour. {SOURCE_CADENCE} Within a run, each source has its own schedule:
      </p>
      <ul>
        {SOURCE_SUMMARY.map((s) => (
          <li key={s.name}>
            <strong>{s.name}.</strong> {s.cadence}
          </li>
        ))}
      </ul>
      <p>
        Each run has a time limit and reads a limited number of feeds and pages; when more are due than fit, the rest wait for the next run. A feed or page that fails to load is retried at growing intervals — up to 7 days for a feed, 14 days for a program page. So the time between a sponsor appearing in public and appearing here ranges from under an hour to a few days, depending on the source. After each hourly run we publish a new snapshot, and public pages are rebuilt from it; the <PendingLink href="/stats">stats page</PendingLink> shows when the latest one was made.
      </p>

      <h2 id="confidence">Confidence thresholds</h2>
      <p>Each detection gets a confidence score from 0 to 100 based on how explicit the signal is: a written “sponsored by” beats a link with a sponsor code, which beats a brand mention near the word “partner”. The score decides where a sponsorship appears:</p>
      <div className="not-prose overflow-x-auto">
        <table className="table w-full">
          <thead>
            <tr>
              <th scope="col">Minimum score</th>
              <th scope="col">Where it appears</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td className="num">{CONFIDENCE.instant}</td>
              <td>Instant alerts (we only interrupt you when we&apos;re sure)</td>
            </tr>
            <tr>
              <td className="num">{CONFIDENCE.public}</td>
              <td>Public brand pages, category pages and counts</td>
            </tr>
            <tr>
              <td className="num">{CONFIDENCE.feed}</td>
              <td>The live feed for members, marked “inferred” below {CONFIDENCE.public} (and, at any score, when there is no written disclosure)</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p>Below {CONFIDENCE.feed} a detection is kept for review only and appears nowhere.</p>

      <h2 id="delay">The {PUBLIC_DELAY_DAYS}-day public window</h2>
      <p>
        Public pages show a sponsorship once the content it appeared in is {PUBLIC_DELAY_DAYS} days old: we date every sponsorship by when the episode, issue or post was published, so one we find later (in an older episode, say) appears on public pages straight away. Paid plans see new ones the hour we find them and get alerts. Public pages show how many newer ones are waiting, so you know the delay is real and not missing data. Public pages are rebuilt after each hourly run.
      </p>

      <h2 id="sizes">Creator sizes</h2>
      <p>Where we know a creator&apos;s audience, we group it into a size band:</p>
      <ul>
        {AUDIENCE_BANDS.map((b) => (
          <li key={b.id}>{b.name}</li>
        ))}
      </ul>
      <p>
        {SIZE_SOURCES} Many creators — most newsletters, for now — therefore have an unknown size. “Pays small creators” means the brand sponsored at least one creator with a known audience under 10k in the last 180 days; a brand that only paid creators of unknown size never gets that label.
      </p>

      <h2 id="programs">Program terms</h2>
      <p>
        Program pages list only the terms a program states — pay model, rates, caps, commission, cookie window, requirements. Each term shows the page it came from and the date we checked it. When two sources disagree we show both as conflicting instead of picking one. Programs whose terms we couldn&apos;t read with high confidence wait for a person to review them before they&apos;re published; programs a person has checked are marked “verified”. We re-check each program page every one to two days and record every change (members on Pro see the history).
      </p>

      <h2 id="limits">What we can&apos;t see</h2>
      <ul>
        <li>
          <strong>Dynamically inserted podcast ads.</strong> Many podcasts insert ads into the audio at download time without listing them in the show notes. If the show notes don&apos;t mention a sponsor, neither do we.
        </li>
        <li>
          <strong>Spoken-only reads.</strong> We don&apos;t transcribe audio or video. A host-read ad that is only spoken, with no link or mention in the description, is invisible to us.
        </li>
        <li>
          <strong>Private deals and rates.</strong> We don&apos;t know what a brand paid a specific creator. Program pages show the rates a program publishes; nothing else is estimated.
        </li>
        <li>
          <strong>Platforms we don&apos;t read yet.</strong> TikTok, Instagram and Twitch are not covered. Where a brand page shows them, it&apos;s from a program page or a disclosure that named them.
        </li>
      </ul>
      <p>So a brand page is a floor, not a ceiling: the brand sponsored at least what&apos;s listed.</p>

      <h2 id="youtube">YouTube</h2>
      <p>
        YouTube coverage will come only through the official YouTube Data API, under the YouTube API Services terms — no scraping of YouTube pages, feeds or captions. It is not switched on yet; until it is, no data from YouTube appears on PatronWire. When it is, YouTube data will be refreshed or deleted within 30 days as the API terms require, and the <PendingLink href="/privacy#youtube">privacy policy</PendingLink> explains what that means for you.
      </p>

      <h2 id="corrections">Corrections and removal</h2>
      <p>
        If something is wrong — the wrong brand, a sponsorship that wasn&apos;t one, an outdated program term — tell us through the <PendingLink href="/remove">removal and correction form</PendingLink> or <PendingLink href="/contact">contact</PendingLink>. We handle requests within 7 days. Creator pages are never indexed by search engines, and any creator can have their page removed.
      </p>
    </ProsePage>
  );
}
