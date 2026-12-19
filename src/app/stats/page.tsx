import type { Metadata } from "next";
import { PendingLink } from "@/components/ui/PendingLink";
import { getStats } from "@/lib/public/data";
import { PLATFORMS } from "@/lib/intel/taxonomy";
import { PUBLIC_DELAY_DAYS } from "@/lib/readmodel/types";
import { fmtDateTime, fmtInt } from "@/lib/public/format";
import { pageMeta } from "@/lib/seo/meta";
import { datasetLd } from "@/lib/seo/jsonld";
import { Breadcrumbs } from "@/components/public/Breadcrumbs";
import { BarList, DayBars } from "@/components/public/Charts";
import { EmptyState } from "@/components/public/EmptyState";
import { JsonLd } from "@/components/public/JsonLd";
import { StatStrip } from "@/components/public/StatStrip";

export const revalidate = 3600;

export const metadata: Metadata = pageMeta({
  title: "Stats — what PatronWire tracks, live counts by source",
  description: "Live counts behind PatronWire: brands, creators and sponsorships tracked, sponsorships by publication day over the last 60 days, coverage by platform and by public source, and detection speed.",
  path: "/stats",
});

export default async function StatsPage() {
  const s = await getStats();
  const daily = s?.daily ?? [];
  const sum60 = daily.reduce((a, d) => a + d.sponsorships, 0);
  const new60 = daily.reduce((a, d) => a + d.brandsNew, 0);

  return (
    <div className="container-site pt-8 sm:pt-10">
      <Breadcrumbs items={[{ name: "Stats", path: "/stats" }]} />
      <section className="pane pane-xl mt-4 p-6 sm:p-10">
        <p className="eyebrow">Open numbers</p>
        <h1 className="h1 mt-2">What we track, counted</h1>
        <p className="lede mt-4 max-w-2xl">
          Every number on this page comes straight from the database snapshot published each hour. Nothing is rounded up or estimated; when a count is zero we leave it out.
        </p>
        {s && (
          <>
            <StatStrip
              className="mt-8"
              items={[
                { label: "Brands tracked", value: s.totals.brandsTracked },
                { label: "Creators tracked", value: s.totals.creatorsTracked },
                { label: "Sponsorships recorded", value: s.totals.sponsorshipsTracked },
                { label: "Open programs", value: s.totals.programsOpen },
              ]}
            />
            <p className="mt-3 text-xs text-ink-3">
              Updated {fmtDateTime(s.meta.generatedAt)} · counts include the newest sponsorships; each one appears on public pages {PUBLIC_DELAY_DAYS} days after the content was published
            </p>
          </>
        )}
      </section>

      {!s ? (
        <EmptyState kind="first-run" className="mt-6" />
      ) : (
        <>
          <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
            <section className="pane p-5 sm:p-6" aria-labelledby="daily">
              <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
                <h2 id="daily" className="h3">Sponsorships by publication day</h2>
                <span className="text-xs text-ink-3">Last {daily.length} days</span>
              </div>
              {sum60 > 0 ? (
                <>
                  <DayBars data={daily.map((d) => ({ day: d.day, value: d.sponsorships }))} label="Sponsorships by the day the content was published" />
                  <p className="mt-3 text-sm text-ink-2">
                    <span className="num text-ink">{fmtInt(sum60)}</span> sponsorships
                    {new60 > 0 && (
                      <>
                        {" "}and <span className="num text-ink">{fmtInt(new60)}</span> brands seen sponsoring for the first time
                      </>
                    )}{" "}
                    in this period.
                  </p>
                </>
              ) : (
                <p className="text-sm text-ink-3">No sponsorship published in this period has been detected yet.</p>
              )}
            </section>
            <section className="pane p-5 sm:p-6" aria-labelledby="platforms">
              <h2 id="platforms" className="h3">By platform</h2>
              <div className="mt-4">
                <BarList items={PLATFORMS.map((p) => ({ key: p.id, label: p.name, value: s.byPlatform[p.id] ?? 0 }))} />
              </div>
              {s.medianDetectHours != null && (
                <p className="mt-5 border-t border-line pt-4 text-sm text-ink-2">
                  Median time from publication to detection (last 30 days):{" "}
                  <span className="num text-ink">{s.medianDetectHours < 48 ? `${Math.round(s.medianDetectHours)} h` : `${Math.round(s.medianDetectHours / 24)} days`}</span>
                </p>
              )}
            </section>
          </div>

          <section className="pane mt-6 overflow-hidden" aria-labelledby="sources">
            <div className="px-5 pb-2 pt-5 sm:px-6">
              <h2 id="sources" className="h3">By source</h2>
              <p className="mt-1 text-xs text-ink-3">Each public source we read, how many sponsorships it contributed, and when it last ran.</p>
            </div>
            {s.bySource.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="table w-full min-w-[30rem]">
                  <thead>
                    <tr>
                      <th scope="col">Source</th>
                      <th scope="col" className="text-right">Sponsorships</th>
                      <th scope="col">Last run</th>
                    </tr>
                  </thead>
                  <tbody>
                    {s.bySource.map((r) => (
                      <tr key={r.source}>
                        <td className="text-ink">{r.name}</td>
                        <td className="num text-right">{fmtInt(r.sponsorships)}</td>
                        <td className="text-sm text-ink-3">{r.lastRunAt ? fmtDateTime(r.lastRunAt) : "Not yet"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="px-6 pb-6 text-sm text-ink-3">No source has run yet.</p>
            )}
          </section>
          <JsonLd
            data={datasetLd({
              name: "PatronWire creator sponsorship counts",
              description: "Counts of brand sponsorships of podcasts, newsletters and creators detected from public disclosures, by day, platform and source.",
              path: "/stats",
              dateModified: s.meta.generatedAt,
            })}
          />
        </>
      )}
      <p className="mt-6 px-1 text-xs text-ink-3">
        How these are counted: <PendingLink href="/methodology" className="underline underline-offset-4">methodology</PendingLink>.
      </p>
    </div>
  );
}
