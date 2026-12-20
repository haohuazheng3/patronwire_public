/**
 * Search results show about 160 characters of a meta description. Every public page writes one that fits whole (no
 * cut-off sentence), says something of its own, and carries the default social card unless its route draws its own.
 */
import { describe, expect, it } from "vitest";
import type { Metadata } from "next";
import { BRAND_SHORT } from "@/content/brand";
import { CATEGORIES, PROGRAM_TYPES } from "@/lib/intel/taxonomy";
import { categoryDescription } from "@/lib/public/categoryCopy";
import { DEFAULT_OG_IMAGE, META_DESCRIPTION_MAX, clampDescription, pageMeta, socialMeta } from "@/lib/seo/meta";

type PageModule = { metadata?: Metadata; generateMetadata?: (props: never) => Promise<Metadata> };

/** Pages with a fixed description: the `metadata` export of the page file. */
const STATIC_PAGES: Record<string, () => Promise<PageModule>> = {
  "/": () => import("@/app/page"),
  "/pricing": () => import("@/app/pricing/page"),
  "/about": () => import("@/app/about/page"),
  "/faq": () => import("@/app/faq/page"),
  "/how-it-works": () => import("@/app/how-it-works/page"),
  "/methodology": () => import("@/app/methodology/page"),
  "/contact": () => import("@/app/contact/page"),
  "/privacy": () => import("@/app/privacy/page"),
  "/terms": () => import("@/app/terms/page"),
  "/cookies": () => import("@/app/cookies/page"),
  "/refunds": () => import("@/app/refunds/page"),
  "/bot": () => import("@/app/bot/page"),
  "/stats": () => import("@/app/stats/page"),
  "/feed": () => import("@/app/feed/page"),
  "/sponsors": () => import("@/app/sponsors/page"),
  "/podcast-sponsors": () => import("@/app/podcast-sponsors/page"),
  "/newsletter-sponsors": () => import("@/app/newsletter-sponsors/page"),
  "/new-sponsors": () => import("@/app/new-sponsors/page"),
  "/remove": () => import("@/app/remove/page"),
  "/install": () => import("@/app/install/page"),
};

/** Directory pages build theirs from the query string; the unfiltered view is the one search engines index. */
const LISTING_PAGES: Record<string, () => Promise<PageModule>> = {
  "/brands": () => import("@/app/brands/page"),
  "/programs": () => import("@/app/programs/page"),
  "/blog": () => import("@/app/blog/page"),
};

function descriptionOf(m: Metadata | undefined): string {
  return typeof m?.description === "string" ? m.description : "";
}

/** What is wrong with a page's description, or null. */
function problem(path: string, description: string): string | null {
  if (description.length <= 50) return `${path}: no description, or one too short to say anything`;
  if (description.endsWith("…")) return `${path}: cut off — "${description}"`;
  if (description.length > META_DESCRIPTION_MAX) return `${path}: ${description.length} characters — "${description}"`;
  return null;
}

function expectFits(path: string, description: string) {
  expect(problem(path, description)).toBeNull();
}

describe("meta descriptions", () => {
  it("the site-wide default fits with room to spare", () => {
    expect(BRAND_SHORT.length).toBeLessThanOrEqual(155);
  });

  it("every static page's description fits in a search result", async () => {
    const problems: string[] = [];
    for (const [path, load] of Object.entries(STATIC_PAGES)) {
      const p = problem(path, descriptionOf((await load()).metadata));
      if (p) problems.push(p);
    }
    expect(problems).toEqual([]);
  }, 60_000);

  it("directory pages fit too, unfiltered", async () => {
    for (const [path, load] of Object.entries(LISTING_PAGES)) {
      const mod = await load();
      const meta = await mod.generateMetadata!({ searchParams: Promise.resolve({}), params: Promise.resolve({}) } as never);
      expectFits(path, descriptionOf(meta));
    }
  }, 60_000);

  it("category pages fit for every category and platform, with a four-digit brand count", () => {
    const snap = { stats: { brands: 1234, sponsorships90d: 0, creators90d: 0, programsOpen: 0 } } as never;
    for (const cat of CATEGORIES) {
      for (const scope of ["all", "podcast", "newsletter"] as const) {
        expectFits(`${scope}/${cat.slug}`, categoryDescription(scope, cat, snap));
        expectFits(`${scope}/${cat.slug} (no snapshot)`, categoryDescription(scope, cat, null));
      }
    }
  });

  it("program type pages fit", async () => {
    const mod = (await import("@/app/programs/type/[type]/page")) as PageModule;
    for (const t of PROGRAM_TYPES) {
      const meta = await mod.generateMetadata!({ params: Promise.resolve({ type: t.slug }), searchParams: Promise.resolve({}) } as never);
      expectFits(`/programs/type/${t.slug}`, descriptionOf(meta));
    }
  }, 60_000);

  it("no two static pages share a description, except the home page and the site default", async () => {
    const seen = new Map<string, string>();
    for (const [path, load] of Object.entries(STATIC_PAGES)) {
      const d = descriptionOf((await load()).metadata);
      expect(seen.get(d), `${path} repeats the description of ${seen.get(d)}`).toBeUndefined();
      seen.set(d, path);
    }
    expect(seen.get(BRAND_SHORT)).toBe("/");
  }, 60_000);
});

describe("clampDescription", () => {
  it("leaves a description that fits untouched", () => {
    expect(clampDescription("Short and whole.")).toBe("Short and whole.");
    expect(clampDescription("  spaced\n out  ")).toBe("spaced out");
  });

  it("cuts a long one at a word, inside the limit, and marks the cut", () => {
    const long = Array.from({ length: 60 }, (_, i) => `word${i}`).join(" ");
    const out = clampDescription(long);
    expect(out.length).toBeLessThanOrEqual(META_DESCRIPTION_MAX);
    expect(out.endsWith("…")).toBe(true);
    expect(long.startsWith(out.slice(0, -1))).toBe(true);
    expect(out.slice(0, -1)).toMatch(/word\d+$/);
  });
});

describe("social card", () => {
  it("every page made with pageMeta names the default image, for Open Graph and (through it) Twitter", () => {
    const m = pageMeta({ title: "T", description: "D", path: "/about" });
    expect(m.openGraph).toMatchObject({ url: "/about", siteName: "PatronWire", images: [DEFAULT_OG_IMAGE] });
    expect(DEFAULT_OG_IMAGE).toMatchObject({ url: "/opengraph-image", width: 1200, height: 630 });
    expect(m.twitter).toMatchObject({ card: "summary_large_image" });
    // No twitter image of its own: Next copies openGraph.images when twitter has none.
    expect(m.twitter && "images" in m.twitter).toBe(false);
  });

  it("a route with its own image file leaves the default out, so the file wins", () => {
    const m = pageMeta({ title: "T", description: "D", path: "/brands/x", ownImage: true });
    expect(m.openGraph && "images" in m.openGraph).toBe(false);
    expect(socialMeta({ title: "T", description: "D", path: "/" , ownImage: true }).openGraph).not.toHaveProperty("images");
  });

  it("the directory pages carry it as well", async () => {
    for (const [path, load] of Object.entries(LISTING_PAGES)) {
      const meta = await (await load()).generateMetadata!({ searchParams: Promise.resolve({}), params: Promise.resolve({}) } as never);
      expect(meta.openGraph, path).toMatchObject({ images: [DEFAULT_OG_IMAGE] });
    }
  }, 60_000);
});
