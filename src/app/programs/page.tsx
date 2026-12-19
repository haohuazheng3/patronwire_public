import type { Metadata } from "next";
import { getPrograms } from "@/lib/public/data";
import { hasProgramFilters, parseProgramFilters, type SearchParams } from "@/lib/public/filters";
import { pageRobots } from "@/lib/seo/meta";
import { ProgramsDirectory } from "@/components/public/ProgramsDirectory";

export const revalidate = 3600;

type Props = { searchParams: Promise<SearchParams> };

export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  const f = parseProgramFilters(await searchParams);
  const title = "Creator programs that pay — affiliate, ambassador & pay-per-view";
  const description =
    "Brands' creator, affiliate and ambassador programs and pay-per-view campaigns: pay model first, every term with its source and the date we checked it. Filter by category, pay model and status.";
  const robots = pageRobots(!hasProgramFilters(f) && f.page === 1);
  return { title, description, alternates: { canonical: "/programs" }, openGraph: { title, description, url: "/programs" }, ...(robots ? { robots } : {}) };
}

export default async function Page({ searchParams }: Props) {
  const f = parseProgramFilters(await searchParams);
  return <ProgramsDirectory index={await getPrograms()} f={f} />;
}
