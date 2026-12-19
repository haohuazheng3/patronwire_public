import { describe, expect, it } from "vitest";
import { CATEGORY_BY_SLUG } from "@/lib/intel/taxonomy";
import { categoryDescription, categoryFaq, categoryIndexable, categoryPath, categoryTitle, MIN_INDEXABLE_BRANDS, scopeBase } from "@/lib/public/categoryCopy";
import { brand, categorySnap, program } from "./fixtures";

const cat = CATEGORY_BY_SLUG["ai-tools"];

describe("category copy", () => {
  it("builds paths per scope", () => {
    expect(scopeBase("all")).toBe("/sponsors");
    expect(categoryPath("podcast", "ai-tools")).toBe("/podcast-sponsors/ai-tools");
    expect(categoryPath("newsletter", "ai-tools")).toBe("/newsletter-sponsors/ai-tools");
  });

  it("titles each scope", () => {
    expect(categoryTitle("all", cat).h1).toBe(`${cat.name} sponsors`);
    expect(categoryTitle("podcast", cat).h1).toBe(`${cat.name} podcast sponsors`);
  });

  it("indexes only categories with enough brands", () => {
    expect(categoryIndexable(null)).toBe(false);
    expect(categoryIndexable(categorySnap({ stats: { brands: MIN_INDEXABLE_BRANDS - 1, sponsorships90d: 0, creators90d: 0, programsOpen: 0 } }))).toBe(false);
    expect(categoryIndexable(categorySnap({ stats: { brands: MIN_INDEXABLE_BRANDS, sponsorships90d: 0, creators90d: 0, programsOpen: 0 } }))).toBe(true);
  });

  it("mentions counts only when there are some", () => {
    expect(categoryDescription("all", cat, null).startsWith(`${cat.name} brands sponsoring`)).toBe(true);
    expect(categoryDescription("all", cat, categorySnap({ stats: { brands: 12, sponsorships90d: 0, creators90d: 0, programsOpen: 0 } }))).toContain("12 ");
  });

  it("writes FAQ answers from the snapshot only", () => {
    expect(categoryFaq("all", cat, categorySnap())).toEqual([]);
    const snap = categorySnap({
      stats: { brands: 7, sponsorships90d: 20, creators90d: 9, programsOpen: 1 },
      brands: [brand({ name: "One" }), brand({ name: "Two" }), brand({ name: "Idle", sponsorships90d: 0 })],
      smallCreatorBrands: [brand({ name: "Smallish" })],
      programs: [program({ status: "open", payModel: "cpa", cpaUsd: 30, brand: { slug: "p", name: "Prog Co", domain: "p.example" } })],
    });
    const faq = categoryFaq("podcast", cat, snap);
    expect(faq[0].a).toContain("One and Two");
    expect(faq[0].a).not.toContain("Idle");
    expect(faq.some((x) => x.a.includes("Smallish"))).toBe(true);
    expect(faq.some((x) => x.a.includes("Prog Co ($30 per sale)"))).toBe(true);
  });
});
