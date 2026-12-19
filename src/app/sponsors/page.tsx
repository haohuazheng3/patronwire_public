import type { Metadata } from "next";
import { getHome } from "@/lib/public/data";
import { pageMeta } from "@/lib/seo/meta";
import { CategoryIndex } from "@/components/public/CategoryPage";

export const revalidate = 3600;

export const metadata: Metadata = pageMeta({
  title: "Sponsors by category — which brands pay creators in each niche",
  description: "Which brands sponsor creators in AI tools, software, finance, health, gaming and every other niche — ranked by recent activity, with the public evidence.",
  path: "/sponsors",
});

export default async function Page() {
  const home = await getHome();
  const counts = Object.fromEntries((home?.categories ?? []).map((c) => [c.slug, { brands: c.brands, sponsorships90d: c.sponsorships90d }]));
  return <CategoryIndex scope="all" counts={counts} />;
}
