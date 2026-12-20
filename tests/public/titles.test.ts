/**
 * Full page titles (with the layout's " · PatronWire" suffix) stay within 70 characters: Bing's Site Scan flags longer
 * ones, and Google cuts them near 60. Titles built from data go through fitTitle; fixed ones are checked here.
 */
import { describe, expect, it } from "vitest";
import type { Metadata } from "next";
import { CATEGORIES } from "@/lib/intel/taxonomy";
import { categoryTitle, type CategoryScope } from "@/lib/public/categoryCopy";
import { TITLE_MAX, TITLE_SUFFIX, fitTitle } from "@/lib/seo/meta";

const full = (t: string) => t + TITLE_SUFFIX;

describe("fitTitle", () => {
  it("keeps the most descriptive candidate that fits with the suffix", () => {
    expect(fitTitle(["AG1 sponsorships — podcasts, newsletters & creators", "AG1 sponsorships"])).toBe("AG1 sponsorships — podcasts, newsletters & creators");
    expect(fitTitle(["Hugging Face sponsorships — podcasts, newsletters & creators", "Hugging Face sponsorships — podcasts & newsletters"])).toBe(
      "Hugging Face sponsorships — podcasts & newsletters",
    );
  });

  it("counts the whole room for an absolute title", () => {
    const t = "x".repeat(65);
    expect(fitTitle([t])).not.toBe(t);
    expect(fitTitle([t], { absolute: true })).toBe(t);
  });

  it("cuts the last candidate at a word when nothing fits", () => {
    const t = fitTitle(["An extraordinarily long program name that nobody would ever shorten for us at all, really"]);
    expect(full(t).length).toBeLessThanOrEqual(TITLE_MAX);
    expect(t.endsWith("…")).toBe(true);
    expect(t).not.toMatch(/\s…$/);
  });

  it("brand, program and creator titles from real names fit", () => {
    const names = ["Hugging Face", "AppSignal", "SAMSUNG - SEA (PH/TH/VN/ID/SG/MY)", "Higgsfield Creator Partnership Program", "Squarespace Circle"];
    for (const n of names) {
      const brand = fitTitle([`${n} sponsorships — podcasts, newsletters & creators`, `${n} sponsorships — podcasts & newsletters`, `${n} sponsorships`, n]);
      const program = fitTitle([`${n} — product / credits only terms & how to apply`, `${n} — terms & how to apply`, `${n} — how to apply`, n]);
      expect(full(brand).length, brand).toBeLessThanOrEqual(TITLE_MAX);
      expect(full(program).length, program).toBeLessThanOrEqual(TITLE_MAX);
    }
  });
});

describe("category titles", () => {
  it("every category in every scope fits", () => {
    for (const scope of ["all", "podcast", "newsletter"] as CategoryScope[]) {
      for (const cat of CATEGORIES) {
        const { meta } = categoryTitle(scope, cat);
        expect(full(meta).length, meta).toBeLessThanOrEqual(TITLE_MAX);
        expect(meta.startsWith(categoryTitle(scope, cat).h1), meta).toBe(true);
      }
    }
  });
});

type PageModule = { metadata?: Metadata; generateMetadata?: () => Promise<Metadata> };
const PAGES: Record<string, () => Promise<PageModule>> = {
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

function titleText(t: Metadata["title"]): { text: string; absolute: boolean } {
  if (typeof t === "string") return { text: t, absolute: false };
  if (t && typeof t === "object" && "absolute" in t && typeof t.absolute === "string") return { text: t.absolute, absolute: true };
  if (t && typeof t === "object" && "default" in t && typeof t.default === "string") return { text: t.default, absolute: true };
  return { text: "", absolute: false };
}

describe("fixed page titles", () => {
  it.each(Object.entries(PAGES))("%s fits", async (_path, load) => {
    const m = await load();
    const meta = m.metadata ?? (m.generateMetadata ? await m.generateMetadata() : {});
    const { text, absolute } = titleText(meta.title);
    expect(text.length).toBeGreaterThan(0);
    expect((absolute ? text : full(text)).length, text).toBeLessThanOrEqual(TITLE_MAX);
  });

  it("the programs directory title fits", async () => {
    const m = (await import("@/app/programs/page")) as unknown as { generateMetadata: (p: { searchParams: Promise<Record<string, string>> }) => Promise<Metadata> };
    const { text } = titleText((await m.generateMetadata({ searchParams: Promise.resolve({}) })).title);
    expect(full(text).length, text).toBeLessThanOrEqual(TITLE_MAX);
  });
});
