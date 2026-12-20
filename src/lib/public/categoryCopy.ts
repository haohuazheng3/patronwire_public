/**
 * Titles, intros and the data-written FAQ for the category pages (/sponsors/<cat>, /podcast-sponsors/<cat>,
 * /newsletter-sponsors/<cat>). Pure: tested in tests/public/categoryCopy.test.ts.
 */
import type { CategorySnapshot } from "@/lib/readmodel/types";
import type { Category } from "@/lib/intel/taxonomy";
import type { Qa } from "@/lib/seo/jsonld";
import { fitTitle } from "@/lib/seo/meta";
import { fmtInt, payHeadline } from "./format";

export type CategoryScope = "all" | "podcast" | "newsletter";

/** A category page is indexed only with at least this many brands (thin pages stay noindex,follow). */
export const MIN_INDEXABLE_BRANDS = 5;

export function scopeBase(scope: CategoryScope): string {
  return scope === "all" ? "/sponsors" : `/${scope}-sponsors`;
}

export function categoryPath(scope: CategoryScope, slug: string): string {
  return `${scopeBase(scope)}/${slug}`;
}

export function categoryTitle(scope: CategoryScope, cat: Category): { h1: string; meta: string } {
  if (scope === "podcast") {
    const h1 = `${cat.name} podcast sponsors`;
    return { h1, meta: fitTitle([`${h1} — brands that sponsor podcasts`, `${h1} — brands & evidence`, h1]) };
  }
  if (scope === "newsletter") {
    const h1 = `${cat.name} newsletter sponsors`;
    return { h1, meta: fitTitle([`${h1} — brands that sponsor newsletters`, `${h1} — brands & evidence`, h1]) };
  }
  const h1 = `${cat.name} sponsors`;
  return { h1, meta: fitTitle([`${h1} — brands that pay creators`, `${h1} — brands paying creators`, h1]) };
}

export function categoryDescription(scope: CategoryScope, cat: Category, snap: CategorySnapshot | null): string {
  const where = scope === "all" ? "podcasts, newsletters and creators" : scope === "podcast" ? "podcasts" : "newsletters";
  const n = snap?.stats.brands ?? 0;
  const lead = n > 0 ? `${fmtInt(n)} ${cat.name} brand${n === 1 ? "" : "s"} sponsoring ${where}` : `${cat.name} brands sponsoring ${where}`;
  return `${lead}, ranked by sponsorships in the last 90 days, with evidence and open programs.`;
}

export function categoryIndexable(snap: CategorySnapshot | null): boolean {
  return Boolean(snap && snap.stats.brands >= MIN_INDEXABLE_BRANDS);
}

function names(list: { name: string }[], max = 5): string {
  const n = list.slice(0, max).map((b) => b.name);
  if (n.length <= 1) return n.join("");
  return `${n.slice(0, -1).join(", ")} and ${n[n.length - 1]}`;
}

export function categoryFaq(scope: CategoryScope, cat: Category, snap: CategorySnapshot): Qa[] {
  const out: Qa[] = [];
  const where = scope === "all" ? "creators" : scope === "podcast" ? "podcasts" : "newsletters";
  const active = snap.brands.filter((b) => b.sponsorships90d > 0);
  if (active.length > 0) {
    out.push({
      q: `Which ${cat.name} brands sponsor ${where}?`,
      a: `The most active in the last 90 days: ${names(active)}. ${fmtInt(snap.stats.brands)} ${cat.name} brand${snap.stats.brands === 1 ? "" : "s"} appear in our public record in total.`,
    });
  }
  if (snap.smallCreatorBrands.length > 0) {
    out.push({
      q: `Which ${cat.name} brands sponsor small ${where}?`,
      a: `${names(snap.smallCreatorBrands)} have sponsored creators with an audience under 10,000 in the last 180 days.`,
    });
  }
  if (snap.newBrands.length > 0) {
    out.push({
      q: `Which ${cat.name} brands started sponsoring recently?`,
      a: `${names(snap.newBrands)} made their first public sponsorship in the last 60 days.`,
    });
  }
  const open = snap.programs.filter((p) => p.status === "open");
  if (open.length > 0) {
    out.push({
      q: `Do ${cat.name} brands have creator programs I can apply to?`,
      a: `Yes — ${open.length === 1 ? "one is" : `${open.length} are`} open, for example ${open
        .slice(0, 3)
        .map((p) => `${p.brand.name} (${payHeadline(p).toLowerCase()})`)
        .join(", ")}.`,
    });
  }
  return out;
}
