import type { Metadata } from "next";
import { getHome } from "@/lib/public/data";
import { pageMeta } from "@/lib/seo/meta";
import { CategoryIndex } from "@/components/public/CategoryPage";

export const revalidate = 3600;

export const metadata: Metadata = pageMeta({
  title: "Podcast sponsors by category",
  description: "Which brands sponsor podcasts in each category, from show notes and disclosed ad reads — ranked by the last 90 days.",
  path: "/podcast-sponsors",
});

export default async function Page() {
  const home = await getHome();
  const counts = Object.fromEntries((home?.categories ?? []).map((c) => [c.slug, { brands: c.brands, sponsorships90d: c.sponsorships90d }]));
  return <CategoryIndex scope="podcast" counts={counts} />;
}
