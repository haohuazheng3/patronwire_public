import type { Metadata } from "next";
import { getLatestNewSponsors } from "@/lib/public/data";
import { pageMeta } from "@/lib/seo/meta";
import { NewSponsorsView } from "@/components/public/NewSponsorsView";

export const revalidate = 3600;

export const metadata: Metadata = pageMeta({
  title: "New sponsors — brands that just started paying creators, every week",
  description: "Brands that just made their first public sponsorship of a podcast, newsletter or creator, week by week, with the evidence — the earliest moment to pitch them.",
  path: "/new-sponsors",
});

export default async function Page() {
  const { weeks, latest } = await getLatestNewSponsors();
  return <NewSponsorsView snap={latest} weeks={weeks} latest />;
}
