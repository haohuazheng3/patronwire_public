/**
 * Blog categories. URL segments (/blog/<slug>) are permanent: never rename a slug, add a redirect if you must.
 * Posts live in src/content/blog/posts/<slug>.md (see lib/public/blog.ts for the format). Posts are .md files on
 * purpose: the public mirror drops every .md except README.md, so published articles never leave the private repo.
 */
export interface BlogCategory {
  slug: string;
  name: string;
  /** One or two sentences: what this category is for, shown on the category page and in metadata. */
  description: string;
}

export const BLOG_CATEGORIES: BlogCategory[] = [
  {
    slug: "sponsorship-playbooks",
    name: "Sponsorship playbooks",
    description: "Practical guides for independent creators: finding sponsors in your niche, pitching them, pricing a read and keeping the deal.",
  },
  {
    slug: "brand-reports",
    name: "Brand reports",
    description: "Who a brand sponsors, on which platforms, how often and at what creator size — written from the public evidence we track.",
  },
  {
    slug: "creator-economy-data",
    name: "Creator economy data",
    description: "Counts and trends from the sponsorships we record across podcasts, newsletters and creator programs, with our method and its limits.",
  },
  {
    slug: "product-updates",
    name: "Product updates",
    description: "What changed in PatronWire: new sources, new alert types, coverage and fixes.",
  },
];

export const BLOG_CATEGORY_BY_SLUG: Record<string, BlogCategory> = Object.fromEntries(BLOG_CATEGORIES.map((c) => [c.slug, c]));
