import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getNewSponsorWeeks, getNewSponsorsWeek } from "@/lib/public/data";
import { parseWeek, weekRangeLabel } from "@/lib/public/week";
import { pageMeta } from "@/lib/seo/meta";
import { NewSponsorsView } from "@/components/public/NewSponsorsView";

export const revalidate = 3600;
export const dynamicParams = true;
export async function generateStaticParams() {
  return [];
}

type Props = { params: Promise<{ week: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { week } = await params;
  if (!parseWeek(week)) return { title: "Week not found" };
  const snap = await getNewSponsorsWeek(week);
  const range = weekRangeLabel(week);
  return pageMeta({
    title: `New sponsors, ${range}`,
    description: snap && snap.brands.length > 0
      ? `${snap.brands.length} brand${snap.brands.length === 1 ? "" : "s"} made their first public creator sponsorship in the week of ${range}: ${snap.brands.slice(0, 4).map((b) => b.name).join(", ")}${snap.brands.length > 4 ? " and more" : ""}.`
      : `Brands that made their first public creator sponsorship in the week of ${range}.`,
    path: `/new-sponsors/${week}`,
    indexable: Boolean(snap && snap.brands.length > 0),
  });
}

export default async function Page({ params }: Props) {
  const { week } = await params;
  if (!parseWeek(week)) notFound();
  const snap = await getNewSponsorsWeek(week);
  if (!snap) notFound();
  const weeks = await getNewSponsorWeeks();
  return <NewSponsorsView snap={snap} weeks={weeks.includes(week) ? weeks : [week, ...weeks]} latest={false} />;
}
