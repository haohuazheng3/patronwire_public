import { describe, expect, it } from "vitest";
import { llmsFullTxt, llmsTxt } from "@/lib/public/llms";
import { CATEGORY_SENTENCE } from "@/lib/seo/siteLd";
import type { StatsSnapshot } from "@/lib/readmodel/types";

const abs = (p: string) => `https://patronwire.com${p}`;

describe("llms.txt", () => {
  it("starts with the name and the category sentence", () => {
    const txt = llmsTxt(abs, null, null);
    expect(txt.startsWith("# PatronWire\n\n> ")).toBe(true);
    expect(txt).toContain(CATEGORY_SENTENCE);
    expect(txt).toContain("https://patronwire.com/methodology");
  });

  it("states coverage only when the snapshot has it", () => {
    expect(llmsTxt(abs, null, null)).not.toContain("tracked;");
    const stats = {
      meta: { generatedAt: "2026-12-19T00:00:00Z", publicBefore: "2026-12-12T00:00:00Z" },
      bySource: [],
      byPlatform: {},
      daily: [],
      medianDetectHours: null,
      totals: { brandsTracked: 0, creatorsTracked: 0, sponsorshipsTracked: 0, sponsorships30d: 0, programsOpen: 0, newBrands30d: 0 },
    } satisfies StatsSnapshot;
    expect(llmsTxt(abs, null, stats)).not.toContain("tracked;");
    const real = { ...stats, totals: { ...stats.totals, brandsTracked: 12, creatorsTracked: 30, sponsorshipsTracked: 90, programsOpen: 2 } };
    expect(llmsTxt(abs, null, real)).toContain("12 brands, 30 creators and 90 sponsorships tracked");
  });

  it("includes pricing and the FAQ in the full version", () => {
    const full = llmsFullTxt(abs, null, null);
    expect(full).toContain("Scout ($10/month or $100/year)");
    expect(full).toContain("## FAQ");
    expect(full).toContain("not connected yet");
  });
});
