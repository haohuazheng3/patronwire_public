import { describe, expect, it } from "vitest";
import {
  brandHref,
  DEFAULT_BRAND_FILTERS,
  filterBrands,
  filterPrograms,
  hasBrandFilters,
  hasProgramFilters,
  matchesQuery,
  paginate,
  pageWindow,
  parseBrandFilters,
  parseProgramFilters,
  programHref,
  programMatchesType,
  searchBrands,
  sortBrands,
  sortPrograms,
} from "@/lib/public/filters";
import { brand, program } from "./fixtures";

describe("parseBrandFilters", () => {
  it("accepts valid values and drops unknown ones", () => {
    const f = parseBrandFilters({ q: "  Example   brand ", category: "ai-tools", platform: "podcast", momentum: "new", small: "1", program: "1", sort: "recent", page: "3" });
    expect(f).toEqual({ q: "Example brand", category: "ai-tools", platform: "podcast", momentum: "new", small: true, program: true, sort: "recent", page: 3 });
    const bad = parseBrandFilters({ category: "nope", platform: "fax", momentum: "hot", small: "yes", sort: "random", page: "-2" });
    expect(bad).toEqual(DEFAULT_BRAND_FILTERS);
  });

  it("takes the first value of repeated params and caps the query", () => {
    const f = parseBrandFilters({ category: ["ai-tools", "gaming"], q: "x".repeat(200) });
    expect(f.category).toBe("ai-tools");
    expect(f.q).toHaveLength(80);
  });

  it("rejects absurd pages", () => {
    expect(parseBrandFilters({ page: "999999" }).page).toBe(1);
    expect(parseBrandFilters({ page: "abc" }).page).toBe(1);
  });

  it("knows when a view is filtered", () => {
    expect(hasBrandFilters(DEFAULT_BRAND_FILTERS)).toBe(false);
    expect(hasBrandFilters({ ...DEFAULT_BRAND_FILTERS, page: 4 })).toBe(false);
    expect(hasBrandFilters({ ...DEFAULT_BRAND_FILTERS, sort: "name" })).toBe(true);
    expect(hasBrandFilters({ ...DEFAULT_BRAND_FILTERS, small: true })).toBe(true);
  });
});

describe("filterBrands / matchesQuery", () => {
  const a = brand({ slug: "a", name: "Café Example", domain: "cafe.example", categories: ["food-beverage"], platforms: ["newsletter"], smallCreatorFriendly: true });
  const b = brand({ slug: "b", name: "Other Brand", domain: "other.example", categories: ["ai-tools"], hasOpenProgram: true, momentum: "cooling" });

  it("matches accent-insensitively across name, domain and category names", () => {
    expect(matchesQuery(a, "cafe")).toBe(true);
    expect(matchesQuery(a, "CAFÉ example")).toBe(true);
    expect(matchesQuery(b, "ai tools")).toBe(true);
    expect(matchesQuery(b, "cafe")).toBe(false);
  });

  it("applies every filter", () => {
    const all = [a, b];
    expect(filterBrands(all, { ...DEFAULT_BRAND_FILTERS, small: true }).map((x) => x.slug)).toEqual(["a"]);
    expect(filterBrands(all, { ...DEFAULT_BRAND_FILTERS, program: true }).map((x) => x.slug)).toEqual(["b"]);
    expect(filterBrands(all, { ...DEFAULT_BRAND_FILTERS, platform: "newsletter" }).map((x) => x.slug)).toEqual(["a"]);
    expect(filterBrands(all, { ...DEFAULT_BRAND_FILTERS, momentum: "cooling" }).map((x) => x.slug)).toEqual(["b"]);
    expect(filterBrands(all, { ...DEFAULT_BRAND_FILTERS, category: "ai-tools" }).map((x) => x.slug)).toEqual(["b"]);
  });
});

describe("sortBrands", () => {
  const x = brand({ slug: "x", name: "Xylo", sponsorships90d: 5, sponsorships30d: 1, creators90d: 1, sponsorshipsAll: 50, firstSeenAt: "2025-01-01T00:00:00Z", lastSeenAt: "2026-11-01T00:00:00Z" });
  const y = brand({ slug: "y", name: "alpha", sponsorships90d: 5, sponsorships30d: 3, creators90d: 4, sponsorshipsAll: 10, firstSeenAt: "2026-10-01T00:00:00Z", lastSeenAt: "2026-12-10T00:00:00Z" });
  const z = brand({ slug: "z", name: "Beta", sponsorships90d: 9, sponsorships30d: 0, creators90d: 2, sponsorshipsAll: 20, firstSeenAt: "2026-05-01T00:00:00Z", lastSeenAt: null });

  it("orders by each sort", () => {
    const slugs = (s: Parameters<typeof sortBrands>[1]) => sortBrands([x, y, z], s).map((b) => b.slug);
    expect(slugs("active")).toEqual(["z", "y", "x"]);
    expect(slugs("recent")).toEqual(["y", "x", "z"]);
    expect(slugs("new")).toEqual(["y", "z", "x"]);
    expect(slugs("creators")).toEqual(["y", "z", "x"]);
    expect(slugs("all")).toEqual(["x", "z", "y"]);
    expect(slugs("name")).toEqual(["y", "z", "x"]);
  });

  it("does not mutate its input", () => {
    const input = [x, y, z];
    sortBrands(input, "name");
    expect(input.map((b) => b.slug)).toEqual(["x", "y", "z"]);
  });
});

describe("paginate / pageWindow", () => {
  const items = Array.from({ length: 50 }, (_, i) => i + 1);

  it("slices and reports the visible range", () => {
    const p = paginate(items, 2, 24);
    expect(p.items[0]).toBe(25);
    expect(p).toMatchObject({ page: 2, pages: 3, total: 50, from: 25, to: 48 });
  });

  it("clamps out-of-range pages to the last page", () => {
    expect(paginate(items, 99, 24)).toMatchObject({ page: 3, from: 49, to: 50 });
    expect(paginate([], 5, 24)).toMatchObject({ page: 1, pages: 1, total: 0, from: 0, to: 0 });
  });

  it("builds a compact window with gaps", () => {
    expect(pageWindow(1, 1)).toEqual([1]);
    expect(pageWindow(5, 10)).toEqual([1, "…", 4, 5, 6, "…", 10]);
    expect(pageWindow(2, 4)).toEqual([1, 2, 3, 4]);
    expect(pageWindow(1, 10)).toEqual([1, 2, "…", 10]);
  });
});

describe("brandHref", () => {
  it("writes only non-default values in a stable order", () => {
    expect(brandHref(DEFAULT_BRAND_FILTERS)).toBe("/brands");
    expect(brandHref({ ...DEFAULT_BRAND_FILTERS, sort: "new", small: true, category: "gaming", q: "a b" })).toBe("/brands?q=a+b&category=gaming&small=1&sort=new");
  });

  it("resets the page when a filter changes and keeps it for page patches", () => {
    const f = { ...DEFAULT_BRAND_FILTERS, page: 4, category: "gaming" };
    expect(brandHref(f, { platform: "podcast" })).toBe("/brands?category=gaming&platform=podcast");
    expect(brandHref(f, { page: 5 })).toBe("/brands?category=gaming&page=5");
    expect(brandHref(f, { category: null })).toBe("/brands");
  });
});

describe("searchBrands", () => {
  const list = [
    brand({ slug: "acme", name: "Acme", domain: "acme.example", sponsorships90d: 1 }),
    brand({ slug: "acme-labs", name: "Acme Labs", domain: "acmelabs.example", sponsorships90d: 9 }),
    brand({ slug: "big-acme", name: "Big Acme", domain: "bigacme.example", sponsorships90d: 50 }),
    brand({ slug: "nacmex", name: "Nacmex", domain: "nacmex.example", sponsorships90d: 99 }),
  ];

  it("ranks exact, prefix, word prefix, then substring", () => {
    expect(searchBrands(list, "acme").map((r) => r.slug)).toEqual(["acme", "acme-labs", "big-acme", "nacmex"]);
  });

  it("returns nothing for an empty query and respects the limit", () => {
    expect(searchBrands(list, "   ")).toEqual([]);
    expect(searchBrands(list, "acme", 2)).toHaveLength(2);
    expect(searchBrands(list, "acme", 0)).toHaveLength(1);
  });
});

describe("programs", () => {
  const open = program({ slug: "open-cash", status: "open", payModel: "cpm", kind: "cpm_campaign", reviewState: "verified" });
  const credits = program({ slug: "credits", status: "open", payModel: "product_only", kind: "credits_only" });
  const closed = program({ slug: "closed", status: "closed", payModel: "rev_share", kind: "affiliate", categories: ["gaming"] });
  const wait = program({ slug: "wait", status: "waitlist", payModel: "flat_fee" });

  it("parses filters", () => {
    expect(parseProgramFilters({ type: "affiliate", pay: "cpm", status: "all", category: "ai-tools" })).toMatchObject({ type: "affiliate", pay: "cpm", status: "all", category: "ai-tools" });
    expect(parseProgramFilters({ type: "x", pay: "barter", status: "maybe" })).toMatchObject({ type: null, pay: null, status: null });
    expect(hasProgramFilters(parseProgramFilters({}))).toBe(false);
  });

  it("matches program types by kind or pay model", () => {
    expect(programMatchesType(open, "pay-per-view")).toBe(true);
    expect(programMatchesType(closed, "affiliate")).toBe(true);
    expect(programMatchesType(credits, "credits-only")).toBe(true);
    expect(programMatchesType(open, "affiliate")).toBe(false);
    expect(programMatchesType(open, "nope")).toBe(false);
  });

  it("shows joinable programs by default, everything with status=all", () => {
    const all = [open, credits, closed, wait];
    const base = parseProgramFilters({});
    expect(filterPrograms(all, base).map((p) => p.slug)).toEqual(["open-cash", "credits", "wait"]);
    expect(filterPrograms(all, { ...base, status: "all" })).toHaveLength(4);
    expect(filterPrograms(all, { ...base, status: "closed" }).map((p) => p.slug)).toEqual(["closed"]);
    expect(filterPrograms(all, { ...base, status: "all", category: "gaming" }).map((p) => p.slug)).toEqual(["closed"]);
  });

  it("sorts open first, cash before credits, verified first", () => {
    expect(sortPrograms([closed, credits, wait, open]).map((p) => p.slug)).toEqual(["open-cash", "credits", "wait", "closed"]);
  });

  it("builds hrefs relative to the base", () => {
    const f = parseProgramFilters({ type: "affiliate", pay: "cpa" });
    expect(programHref(f)).toBe("/programs?type=affiliate&pay=cpa");
    expect(programHref(f, {}, "/programs/type/affiliate")).toBe("/programs/type/affiliate?pay=cpa");
    expect(programHref(f, { page: 2 })).toBe("/programs?type=affiliate&pay=cpa&page=2");
  });
});
