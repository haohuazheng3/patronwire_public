import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { CATEGORY_BY_SLUG } from "@/lib/intel/taxonomy";
import { getPlatformCategory } from "@/lib/public/data";
import { CategoryPage, categoryMetadata } from "@/components/public/CategoryPage";

export const revalidate = 3600;
export const dynamicParams = true;
export async function generateStaticParams() {
  return [];
}

type Props = { params: Promise<{ category: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { category } = await params;
  const cat = CATEGORY_BY_SLUG[category];
  if (!cat) return { title: "Category not found" };
  return categoryMetadata("newsletter", cat, await getPlatformCategory("newsletter", category));
}

export default async function Page({ params }: Props) {
  const { category } = await params;
  const cat = CATEGORY_BY_SLUG[category];
  if (!cat) notFound();
  return <CategoryPage scope="newsletter" cat={cat} snap={await getPlatformCategory("newsletter", category)} />;
}
