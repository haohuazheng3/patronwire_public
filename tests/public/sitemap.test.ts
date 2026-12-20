import { describe, expect, it } from "vitest";
import type { SitemapIndex } from "@/lib/readmodel/types";
import { brandChunks, categoryPath, indexEntries, listsUrls, parsePart, partEntries, partIds, partLastmod, SITEMAP_CHUNK, sitemapGate, staticPages } from "@/lib/public/sitemap";
import { sitemapIndexXml, urlsetXml } from "@/lib/public/xml";
import { program } from "./fixtures";

const abs = (p: string) => `https://patronwire.com${p}`;
const sm: SitemapIndex = {
  meta: { generatedAt: "2026-12-19T07:10:00.000Z", publicBefore: "2026-12-12T07:10:00.000Z" },
  brands: [
    { slug: "a", lastmod: "2026-12-01T00:00:00.000Z" },
    { slug: "b", lastmod: "2026-12-05T00:00:00.000Z" },
  ],
  programs: [{ slug: "p", lastmod: "2026-11-01T00:00:00.000Z" }],
  categories: [
    { slug: "ai-tools", lastmod: "2026-12-10T00:00:00.000Z" },
    { slug: "podcast-sponsors/ai-tools", lastmod: "2026-12-11T00:00:00.000Z" },
  ],
  newSponsorWeeks: ["2026-w50"],
};

describe("sitemap model", () => {
  it("lists parts, splitting brands into chunks", () => {
    expect(partIds(null)).toEqual(["pages", "brands-0", "programs", "categories", "weeks"]);
    const many = { ...sm, brands: Array.from({ length: SITEMAP_CHUNK + 1 }, (_, i) => ({ slug: `b${i}`, lastmod: "2026-01-01" })) };
    expect(brandChunks(many)).toBe(2);
    expect(partIds(many)).toContain("brands-1");
  });

  it("parses part file names strictly", () => {
    expect(parsePart("pages.xml", sm)).toBe("pages");
    expect(parsePart("brands-0.xml", sm)).toBe("brands-0");
    expect(parsePart("brands-1.xml", sm)).toBeNull();
    expect(parsePart("pages", sm)).toBeNull();
    expect(parsePart("../etc.xml", sm)).toBeNull();
  });

  it("maps category slugs to paths", () => {
    expect(categoryPath("ai-tools")).toBe("/sponsors/ai-tools");
    expect(categoryPath("podcast-sponsors/ai-tools")).toBe("/podcast-sponsors/ai-tools");
    expect(categoryPath("/newsletter-sponsors/gaming")).toBe("/newsletter-sponsors/gaming");
  });

  it("builds entries with day-precision lastmod", () => {
    expect(partEntries("brands-0", sm, abs)).toEqual([
      { loc: "https://patronwire.com/brands/a", lastmod: "2026-12-01" },
      { loc: "https://patronwire.com/brands/b", lastmod: "2026-12-05" },
    ]);
    expect(partEntries("categories", sm, abs).map((e) => e.loc)).toEqual(["https://patronwire.com/sponsors/ai-tools", "https://patronwire.com/podcast-sponsors/ai-tools"]);
    expect(partEntries("weeks", sm, abs)).toEqual([{ loc: "https://patronwire.com/new-sponsors/2026-w50", lastmod: null }]);
    expect(partEntries("programs", null, abs)).toEqual([]);
  });

  it("never lists creator pages", () => {
    const all = partIds(sm).flatMap((id) => partEntries(id, sm, abs));
    expect(all.some((e) => e.loc.includes("/creators/"))).toBe(false);
    expect(staticPages(null).some((p) => p.path.startsWith("/creators"))).toBe(false);
  });

  it("dates a part by its newest entry", () => {
    expect(partLastmod(partEntries("brands-0", sm, abs), null)).toBe("2026-12-05");
    expect(partLastmod([], "2026-12-19T07:10:00Z")).toBe("2026-12-19");
  });

  it("leaves out pages that answer noindex: thin categories, closed unverified programs, programs the index lacks", () => {
    const big: SitemapIndex = {
      ...sm,
      programs: [
        { slug: "open-one", lastmod: "2026-12-01" },
        { slug: "closed-auto", lastmod: "2026-12-01" },
        { slug: "closed-verified", lastmod: "2026-12-01" },
        { slug: "gone", lastmod: "2026-12-01" },
      ],
      categories: [
        { slug: "ai-tools", lastmod: "2026-12-10" },
        { slug: "gaming", lastmod: "2026-12-10" },
        { slug: "finance", lastmod: "2026-12-10" },
        { slug: "podcast-sponsors/gaming", lastmod: "2026-12-10" },
      ],
    };
    const home = { categories: [{ slug: "ai-tools", brands: 5, sponsorships90d: 9 }, { slug: "gaming", brands: 4, sponsorships90d: 9 }] } as unknown as Parameters<typeof sitemapGate>[0];
    const programs = {
      meta: sm.meta,
      programs: [
        program({ slug: "open-one", status: "open" }),
        program({ slug: "closed-auto", status: "closed", reviewState: "auto" }),
        program({ slug: "closed-verified", status: "closed", reviewState: "verified" }),
      ],
    };
    const gate = sitemapGate(home, programs);
    expect(partEntries("categories", big, abs, gate).map((e) => e.loc)).toEqual([
      "https://patronwire.com/sponsors/ai-tools", // 5 brands: indexable
      "https://patronwire.com/podcast-sponsors/gaming", // platform snapshots not read: listed as the publisher wrote it
    ]);
    expect(partEntries("programs", big, abs, gate).map((e) => e.loc)).toEqual(["https://patronwire.com/programs/open-one", "https://patronwire.com/programs/closed-verified"]);
    // Without the snapshots nothing extra is filtered (never an empty sitemap because a read failed).
    expect(partEntries("programs", big, abs, sitemapGate(null, null))).toHaveLength(4);
  });

  it("adds indexable platform category pages from their own snapshots and drops thin ones the publisher listed", () => {
    const cats: SitemapIndex = {
      ...sm,
      categories: [
        { slug: "ai-tools", lastmod: "2026-12-10" },
        { slug: "podcast-sponsors/gaming", lastmod: "2026-12-10" }, // 2 brands on the podcast page: noindex
        { slug: "newsletter-sponsors/ai-tools", lastmod: "2026-12-10" },
      ],
    };
    const platformBrands = new Map([
      ["podcast-sponsors/ai-tools", 7],
      ["podcast-sponsors/gaming", 2],
      ["newsletter-sponsors/ai-tools", 5],
      ["newsletter-sponsors/gaming", 0],
    ]);
    const entries = partEntries("categories", cats, abs, sitemapGate(null, null, platformBrands));
    expect(entries.map((e) => e.loc)).toEqual([
      "https://patronwire.com/sponsors/ai-tools", // home snapshot missing: kept as listed
      "https://patronwire.com/newsletter-sponsors/ai-tools", // listed by the publisher and indexable (5 brands)
      "https://patronwire.com/podcast-sponsors/ai-tools", // indexable, not listed by the publisher: added
    ]);
    // Added pages carry the snapshot run's date; nothing is listed twice.
    expect(entries[2].lastmod).toBe("2026-12-19");
    expect(new Set(entries.map((e) => e.loc)).size).toBe(entries.length);
    // Without a SitemapIndex there is nothing to add to.
    expect(partEntries("categories", null, abs, sitemapGate(null, null, platformBrands))).toEqual([]);
  });
});

describe("the blog's sitemap in the index", () => {
  const parts = [{ loc: abs("/sitemaps/pages.xml"), lastmod: "2026-12-19" }];
  const blog = abs("/blog/sitemap.xml");

  it("tells an empty urlset from one with a URL", () => {
    expect(listsUrls(urlsetXml([]))).toBe(false);
    expect(listsUrls(urlsetXml([{ loc: abs("/blog/sponsorship-playbooks/first-post"), lastmod: "2026-12-20" }]))).toBe(true);
    expect(listsUrls("")).toBe(false);
    expect(listsUrls("<html><body>Not found</body></html>")).toBe(false);
  });

  it("is left out while the blog has no post", () => {
    const entries = indexEntries(parts, { loc: blog, listed: false });
    expect(entries).toEqual(parts);
    expect(sitemapIndexXml(entries)).not.toContain("/blog/sitemap.xml");
  });

  it("appears, dated by the newest post, as soon as there is one", () => {
    const entries = indexEntries(parts, { loc: blog, listed: true, lastmod: "2026-12-20T09:00:00.000Z" });
    expect(entries).toEqual([...parts, { loc: blog, lastmod: "2026-12-20" }]);
    expect(sitemapIndexXml(indexEntries(parts, { loc: blog, listed: true }))).toContain("<loc>https://patronwire.com/blog/sitemap.xml</loc>");
  });
});
