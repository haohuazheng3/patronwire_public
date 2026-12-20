import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PROGRAM_TYPES } from "@/lib/intel/taxonomy";
import { getPrograms } from "@/lib/public/data";
import { hasProgramFilters, parseProgramFilters, programMatchesType, type SearchParams } from "@/lib/public/filters";
import { clampDescription, pageRobots, socialMeta } from "@/lib/seo/meta";
import { ProgramsDirectory } from "@/components/public/ProgramsDirectory";

// No `revalidate`: the page reads searchParams (filters, paging), so it renders per request. It reads only the
// object-store snapshot through the data cache, never the database.

type Props = { params: Promise<{ type: string }>; searchParams: Promise<SearchParams> };

const BLURB: Record<string, string> = {
  "pay-per-view": "Campaigns that pay creators per 1,000 views of a post, usually with a cap per post and a total budget.",
  "flat-fee": "Brands that pay a fixed fee per video, episode or post through their own creator program.",
  affiliate: "Programs that pay a commission or a fixed amount per sale or lead you refer.",
  ambassador: "Longer-term ambassador programs: perks, product, sometimes pay, for creators who post regularly.",
  ugc: "Programs that pay for user-generated content the brand uses in its own channels.",
  "credits-only": "Programs that give product or credits, not cash. Useful to know before you pitch.",
};

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const { type } = await params;
  const t = PROGRAM_TYPES.find((x) => x.slug === type);
  if (!t) return { title: "Program type not found" };
  const f = parseProgramFilters(await searchParams);
  const index = await getPrograms();
  const n = index?.programs.filter((p) => programMatchesType(p, t.slug) && p.status === "open").length ?? 0;
  const title = `${t.name} for creators`;
  const description = clampDescription(`${BLURB[t.slug] ?? ""} ${n > 0 ? `${n} open now, ` : ""}with every term sourced and dated.`);
  const robots = pageRobots(n > 0 && !hasProgramFilters(f) && f.page === 1);
  const path = `/programs/type/${t.slug}`;
  return { title, description, alternates: { canonical: path }, ...socialMeta({ title, description, path }), ...(robots ? { robots } : {}) };
}

export default async function Page({ params, searchParams }: Props) {
  const { type } = await params;
  if (!PROGRAM_TYPES.some((t) => t.slug === type)) notFound();
  const f = parseProgramFilters(await searchParams);
  return <ProgramsDirectory index={await getPrograms()} f={{ ...f, type: null }} typeSlug={type} />;
}
