/**
 * Category classification from public text (a brand's homepage title + meta description, a show's genres) using
 * the taxonomy keywords (lib/intel/taxonomy.ts). Pure. Conservative: a category needs a clear lead; ties and weak
 * hits return nothing rather than a guess ("other" is set by the caller).
 */
import { CATEGORIES } from "./taxonomy";

/** Weight per keyword: multi-word and long keywords are stronger evidence than "ai" / "app". */
function weight(k: string): number {
  if (k.includes(" ")) return 3;
  if (k.length >= 7) return 2;
  if (k.length <= 3) return 1;
  return 1.5;
}

const COMPILED = CATEGORIES.filter((c) => c.keywords.length).map((c) => ({
  slug: c.slug,
  res: c.keywords.map((k) => ({ re: new RegExp(`(?:^|[^a-z0-9])${k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "[\\s-]+")}(?:s|es)?(?=$|[^a-z0-9])`, "i"), w: weight(k) })),
}));

export function scoreCategories(text: string): { slug: string; score: number }[] {
  const t = text.toLowerCase();
  const out: { slug: string; score: number }[] = [];
  for (const c of COMPILED) {
    let score = 0;
    for (const { re, w } of c.res) if (re.test(t)) score += w;
    if (score > 0) out.push({ slug: c.slug, score });
  }
  return out.sort((a, b) => b.score - a.score);
}

/** Up to `max` categories with a score ≥ 2 that are within 60% of the best one. */
export function classifyText(text: string, max = 2): string[] {
  const s = scoreCategories(text);
  if (!s.length || s[0].score < 2) return [];
  return s.filter((x) => x.score >= 2 && x.score >= s[0].score * 0.6).slice(0, max).map((x) => x.slug);
}

/** Apple Podcasts genre names → our categories (creator niches). Shows without a mapping get none. */
export const APPLE_GENRE_CATEGORIES: Record<string, string[]> = {
  Technology: ["consumer-tech", "software-saas"],
  "Tech News": ["consumer-tech"],
  Business: ["business-services"],
  Entrepreneurship: ["business-services"],
  Investing: ["finance-fintech"],
  Careers: ["education-learning"],
  Management: ["business-services"],
  Marketing: ["business-services"],
  Education: ["education-learning"],
  "Language Learning": ["education-learning"],
  "How To": ["education-learning"],
  "Self-Improvement": ["health-wellness"],
  "Health & Fitness": ["health-wellness"],
  "Mental Health": ["health-wellness"],
  Nutrition: ["health-wellness", "food-beverage"],
  Fitness: ["health-wellness"],
  Medicine: ["health-wellness"],
  "Alternative Health": ["health-wellness"],
  Sexuality: ["dating-social"],
  Relationships: ["dating-social"],
  "Leisure": ["home-lifestyle"],
  "Home & Garden": ["home-lifestyle"],
  "Video Games": ["gaming"],
  Games: ["gaming"],
  "Food": ["food-beverage"],
  "Fashion & Beauty": ["fashion-apparel", "beauty-personal-care"],
  Places: ["travel-mobility"],
  "Places & Travel": ["travel-mobility"],
  Travel: ["travel-mobility"],
  "Pets & Animals": ["pets"],
  "TV & Film": ["media-entertainment"],
  Music: ["media-entertainment"],
  News: ["media-entertainment"],
  "Daily News": ["media-entertainment"],
  Comedy: ["media-entertainment"],
  "Society & Culture": ["media-entertainment"],
  Science: ["education-learning"],
  Arts: ["creator-tools"],
  Design: ["creator-tools"],
  "Visual Arts": ["creator-tools"],
  "Performing Arts": ["media-entertainment"],
  Sports: ["media-entertainment"],
  "True Crime": ["media-entertainment"],
  History: ["education-learning"],
};

export function categoriesFromGenres(genres: string[]): string[] {
  const out = new Set<string>();
  for (const g of genres) for (const c of APPLE_GENRE_CATEGORIES[g] ?? []) out.add(c);
  return [...out].slice(0, 3);
}
