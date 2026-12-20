import type { Metadata } from "next";
import { PendingLink } from "@/components/ui/PendingLink";
import { getStats } from "@/lib/public/data";
import { BRAND_ONE_LINER, BRAND_SHORT } from "@/content/brand";
import { CONTACT_EMAIL, CONTENT_UPDATED, LAUNCH_YEAR, OPERATOR, PRICE_FROM, SOURCE_CADENCE, SOURCE_SUMMARY, TRIAL_DAYS } from "@/content/site";
import { PLANS } from "@/lib/plans";
import { fmtDate, fmtInt } from "@/lib/public/format";
import { pageMeta } from "@/lib/seo/meta";
import { ProsePage } from "@/components/public/Prose";

// Regenerated hourly for the Coverage row, which reads the published stats snapshot.
export const revalidate = 3600;

export const metadata: Metadata = pageMeta({
  title: "About PatronWire — sponsorship intelligence for independent creators",
  description: "What PatronWire is, where its sponsorship data comes from, how often each source is read, what it costs, who runs it and how to get in touch.",
  path: "/about",
});

export default async function AboutPage() {
  const stats = await getStats();
  const t = stats?.totals;
  const coverage =
    t && t.sponsorshipsTracked > 0
      ? `${fmtInt(t.brandsTracked)} brands, ${fmtInt(t.creatorsTracked)} creators and ${fmtInt(t.sponsorshipsTracked)} sponsorships tracked (as of ${fmtDate(stats!.meta.generatedAt)})`
      : null;

  const facts: [string, React.ReactNode][] = [
    ["What it is", BRAND_SHORT],
    ["Operated by", <>{OPERATOR} Contact: <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a></>],
    ["Sources", SOURCE_SUMMARY.map((s) => s.name).join(", ") + "."],
    ["How often we read them", <>{SOURCE_CADENCE} <PendingLink href="/methodology#cadence">The schedule for each source</PendingLink></>],
    ...(coverage ? ([["Coverage", <>{coverage} — <PendingLink href="/stats">current counts</PendingLink></>]] as [string, React.ReactNode][]) : []),
    ["Pricing", <>Free plan; paid plans from ${PRICE_FROM}/month (Scout), ${PLANS.pro.monthly} (Pro) and ${PLANS.studio.monthly} (Studio). <PendingLink href="/pricing">Pricing</PendingLink></>],
    ["Free plan", `Yes — a weekly digest of new sponsors in your niche, ${PLANS.free.limits.rules} alert rule, ${PLANS.free.limits.instantPerMonth} instant alert a month and ${PLANS.free.limits.profileViewsPerMonth} full brand profiles a month. New accounts get ${TRIAL_DAYS} days of Pro, no card needed.`],
    ["Launched", String(LAUNCH_YEAR)],
    ["Contact", <a key="c" href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>],
  ];

  return (
    <ProsePage title="About PatronWire" eyebrow="About" path="/about" updated={CONTENT_UPDATED}>
      <p>{BRAND_ONE_LINER}</p>
      <p>
        Independent creators usually find sponsors by guessing: pitching brands that never pay people their size, or hearing about a program after it fills up. Meanwhile the evidence is public — in show notes, newsletter sponsor blocks and brands&apos; own program pages — just scattered across thousands of places. PatronWire reads those places on a schedule — feeds in hourly runs, program pages in a daily run — ties every mention to the right brand, and keeps the receipts.
      </p>

      <h2 id="facts">Key facts</h2>
      <div className="not-prose overflow-x-auto">
        <table className="table w-full">
          <tbody>
            {facts.map(([k, v]) => (
              <tr key={k}>
                <th scope="row" className="w-36 align-top font-medium text-ink-3">{k}</th>
                <td className="text-ink-2">{v}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2 id="principles">How we work</h2>
      <ul>
        <li><strong>Evidence first.</strong> Every sponsorship links to the public page it came from. If we can&apos;t link it, we don&apos;t publish it.</li>
        <li><strong>Facts, not judgements.</strong> We say “disclosed” or “inferred” sponsorship. We never say anyone broke a rule.</li>
        <li><strong>No personal data hoarding.</strong> We never collect personal contact details. Creator pages are hidden from search engines, and anyone can ask us to remove theirs.</li>
        <li><strong>Polite collection.</strong> We follow robots.txt and each source&apos;s terms, and identify our crawler. <PendingLink href="/bot">About PatronWireBot</PendingLink>.</li>
        <li><strong>Honest numbers.</strong> No invented user counts, testimonials or estimates. When we don&apos;t know, the page says so.</li>
      </ul>

      <h2 id="more">More</h2>
      <p>
        <PendingLink href="/how-it-works">How it works</PendingLink> · <PendingLink href="/methodology">Methodology</PendingLink> · <PendingLink href="/faq">FAQ</PendingLink> · <PendingLink href="/contact">Contact</PendingLink>
      </p>
    </ProsePage>
  );
}
