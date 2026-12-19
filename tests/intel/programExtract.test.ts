/**
 * Program-page term extraction on real brand pages (fetched 2026-12-19, scripts/styles/attributes stripped).
 * Precision first: a number only becomes a term when the page states it as one.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { contentHash, diffTerms, extractTerms, hashLine, headlinePayout, looksLikeProgramPage, mainText } from "@/lib/intel/programExtract";

const page = (name: string) => readFileSync(`tests/intel/fixtures/programs/${name}.html`, "utf8");
const terms = (name: string, url: string) => extractTerms(page(name), url);

describe("extractTerms on real program pages", () => {
  it("HeyGen affiliate: tiered recurring commission, 6 months, 30-day window, 5K follower minimum", () => {
    const t = terms("heygen-affiliate", "https://www.heygen.com/geniverse/affiliate-program");
    expect(t.kind).toBe("affiliate");
    expect(t.payModel).toBe("rev_share");
    expect(t.commissionPct).toBe(30);
    expect(t.commissionMonths).toBe(6);
    expect(t.cookieDays).toBe(30);
    expect(t.minAudience).toBe(5000);
    expect(t.evidence.minAudience).toMatch(/5K\+ followers/);
    expect(t.status).toBe("open");
  });

  it("Kit: testimonial subscriber counts are not an audience minimum; PartnerStack apply link and role email", () => {
    const t = terms("kit-affiliate", "https://kit.com/affiliate");
    expect(t.commissionPct).toBe(50);
    expect(t.cookieDays).toBe(90);
    expect(t.minAudience).toBeNull(); // "YouTuber with 1M+ subscribers" is a testimonial
    expect(t.applyUrl).toMatch(/^https:\/\/dash\.partnerstack\.com\/application\?company=kit/);
    expect(t.contactEmail).toBe("affiliates@kit.com");
    expect(looksLikeProgramPage(t, mainText(page("kit-affiliate")).text)).toEqual({ program: true, confident: true });
  });

  it("Adobe: 85% of the first month is a one-month commission, not 8.33% or a recurring rate", () => {
    const t = terms("adobe-affiliate", "https://www.adobe.com/affiliates.html");
    expect(t.commissionPct).toBe(85);
    expect(t.commissionMonths).toBe(1);
    expect(t.cookieDays).toBe(30);
    expect(t.applyUrl).toMatch(/partnerize\.com/);
  });

  it("Notion: $50 per activated sign up plus 20% of year-one revenue = hybrid, 12 months", () => {
    const t = terms("notion-affiliate", "https://www.notion.com/affiliates");
    expect(t.payModel).toBe("hybrid");
    expect(t.cpaUsd).toBe(50);
    expect(t.commissionPct).toBe(20);
    expect(t.commissionMonths).toBe(12);
  });

  it("Semrush: per-sale bounty with a 120-day cookie", () => {
    const t = terms("semrush-affiliate", "https://www.semrush.com/lp/affiliate-program/en/");
    expect(t.payModel).toBe("cpa");
    expect(t.cpaUsd).toBe(300);
    expect(t.cookieDays).toBe(120);
    expect(t.contactEmail).toBe("affiliates@semrush.com");
  });

  it("Runway CPP and Manus Fellows: perks only (complimentary plan, free credits)", () => {
    const r = terms("runway-cpp", "https://runway.com/creative-partners-program");
    expect(r.payModel).toBe("product_only");
    expect(r.kind).toBe("credits_only");
    expect(r.evidence.payModel).toMatch(/complimentary Max plan/);
    const m = terms("manus-fellows", "https://manus.im/fellows");
    expect(m.payModel).toBe("product_only");
  });

  it("HeyGen Insiders: paid on views (rate not published) with a 1K follower minimum", () => {
    const t = terms("heygen-insiders", "https://www.heygen.com/geniverse/heygen-insiders");
    expect(t.kind).toBe("cpm_campaign");
    expect(t.payModel).toBe("cpm");
    expect(t.cpmUsd).toBeNull();
    expect(t.minAudience).toBe(1000);
  });

  it("Lovable ambassadors: applications closed", () => {
    const t = terms("lovable-ambassadors", "https://community.lovable.app/ambassadors");
    expect(t.status).toBe("closed");
    expect(t.kind).toBe("ambassador");
    expect(looksLikeProgramPage(t, mainText(page("lovable-ambassadors")).text).program).toBe(true);
  });

  it("Buzzsprout: a sample referral link (referrerid=xxxxx) is not an apply link; no invented terms", () => {
    const t = terms("buzzsprout-affiliate", "https://www.buzzsprout.com/affiliate");
    expect(t.applyUrl).toBeNull();
    expect(t.payModel).toBe("unknown");
    expect(t.commissionPct).toBeNull();
  });

  it("every evidence sentence is short", () => {
    for (const n of ["heygen-affiliate", "kit-affiliate", "adobe-affiliate", "notion-affiliate", "semrush-affiliate"]) {
      for (const e of Object.values(terms(n, "https://example.com/").evidence)) expect(e.length).toBeLessThanOrEqual(200);
    }
  });
});

describe("hashing and diffs", () => {
  it("keeps digits but drops clock/calendar noise", () => {
    expect(hashLine("Earn 30% commission")).not.toBe(hashLine("Earn 25% commission"));
    expect(hashLine("Updated 3 minutes ago · Earn 30%")).toBe(hashLine("Updated 12 minutes ago · Earn 30%"));
    expect(hashLine("Posted Dec 19, 2026")).toBe(hashLine("Posted Dec 20, 2026"));
  });

  it("content hash ignores copyright lines and whitespace", () => {
    expect(contentHash("Earn 30% commission\n© 2026 Example Inc.")).toBe(contentHash("Earn   30% commission\n© 2027 Example Inc."));
    expect(contentHash("Earn 30% commission")).not.toBe(contentHash("Earn 20% commission"));
  });

  it("diffTerms reports changed fields only and headlinePayout prefers flat fees", () => {
    const t = terms("heygen-affiliate", "https://www.heygen.com/geniverse/affiliate-program");
    expect(diffTerms({ commissionPct: 30, commissionMonths: 6, cookieDays: 30, payModel: "rev_share", minAudience: 5000, status: "open" }, t)).toEqual([]);
    expect(diffTerms({ commissionPct: 25, commissionMonths: 6, cookieDays: 30, payModel: "rev_share", minAudience: 5000, status: "open" }, t)).toContain("commissionPct");
    expect(headlinePayout({ payMax: 500, payMin: 100, cpaUsd: 20, capPerPostUsd: null })).toBe(500);
    expect(headlinePayout({ payMax: null, payMin: null, cpaUsd: 20, capPerPostUsd: null })).toBe(20);
  });
});
