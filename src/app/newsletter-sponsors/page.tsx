import type { Metadata } from "next";
import { getHome } from "@/lib/public/data";
import { pageMeta } from "@/lib/seo/meta";
import { CategoryIndex } from "@/components/public/CategoryPage";

export const revalidate = 3600;

export const metadata: Metadata = pageMeta({
  title: "Newsletter sponsors by category",
  description: "Which brands sponsor newsletters in each category, from sponsor blocks and paid links — ranked by the last 90 days.",
  path: "/newsletter-sponsors",
});

export default async function Page() {
  const home = await getHome();
  const counts = Object.fromEntries((home?.categories ?? []).map((c) => [c.slug, { brands: c.brands, sponsorships90d: c.sponsorships90d }]));
  return <CategoryIndex scope="newsletter" counts={counts} />;
}
