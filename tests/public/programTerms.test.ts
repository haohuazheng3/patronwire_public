import { describe, expect, it } from "vitest";
import { budgetLeftPct, camelField, hasConflict, pickTerms, programTerms, publicChange, termLabel, termValue } from "@/lib/public/programTerms";
import { program } from "./fixtures";

describe("programTerms", () => {
  it("lists only stated terms, each with its source", () => {
    const p = program({
      payModel: "cpm",
      cpmUsd: 2,
      capPerPostUsd: 300,
      budgetTotalUsd: 10000,
      budgetRemainingUsd: 2500,
      fieldSources: {
        cpmUsd: { url: "https://brand.example/campaign", at: "2026-12-01T00:00:00Z" },
        cap_per_post_usd: { url: "https://other.example/listing", at: "2026-12-02T00:00:00Z", conflict: true },
      },
    });
    const rows = programTerms(p);
    const fields = rows.map((r) => r.field);
    expect(fields).toContain("payModel");
    expect(fields).toContain("cpmUsd");
    expect(fields).not.toContain("commissionPct");
    expect(rows.find((r) => r.field === "cpmUsd")?.source).toEqual({ url: "https://brand.example/campaign", at: "2026-12-01T00:00:00Z", conflict: false });
    expect(rows.find((r) => r.field === "capPerPostUsd")?.source?.conflict).toBe(true);
    expect(rows.find((r) => r.field === "payModel")?.source).toBeNull();
    expect(hasConflict(p)).toBe(true);
    expect(budgetLeftPct(p)).toBe(25);
  });

  it("handles missing budgets", () => {
    expect(budgetLeftPct({ budgetTotalUsd: null, budgetRemainingUsd: 5 })).toBeNull();
    expect(budgetLeftPct({ budgetTotalUsd: 0, budgetRemainingUsd: 0 })).toBeNull();
    expect(budgetLeftPct({ budgetTotalUsd: 100, budgetRemainingUsd: 150 })).toBe(100);
  });
});

describe("change log", () => {
  it("keeps only public term fields", () => {
    expect(camelField("cap_per_post_usd")).toBe("capPerPostUsd");
    expect(pickTerms({ pay_min: 100, contact_email: "partnerships@brand.example", content_hash: "x", status: "open" })).toEqual({ payMin: 100, status: "open" });
    expect(pickTerms(null)).toEqual({});
  });

  it("reduces a change row to its public fields, or drops it", () => {
    const c = publicChange({ changedAt: "2026-12-01T00:00:00.000Z", fields: ["commission_pct", "contact_email"], before: { commission_pct: 20, contact_email: "a@b.example" }, after: { commission_pct: 25, contact_email: "c@d.example" } });
    expect(c).toEqual({ changedAt: "2026-12-01T00:00:00.000Z", fields: ["commissionPct"], before: { commissionPct: 20 }, after: { commissionPct: 25 } });
    expect(publicChange({ changedAt: "x", fields: ["contact_email"], before: null, after: { contact_email: "x@y.example" } })).toBeNull();
  });

  it("infers changed fields when the row lists none", () => {
    const c = publicChange({ changedAt: "x", fields: [], before: { status: "open", payMin: 100 }, after: { status: "closed", payMin: 100 } });
    expect(c?.fields).toEqual(["status"]);
  });

  it("formats values", () => {
    expect(termLabel("cpmUsd")).toBe("Rate per 1,000 views");
    expect(termValue("cpmUsd", 1.5)).toBe("$1.50");
    expect(termValue("commissionPct", 30)).toBe("30%");
    expect(termValue("commissionMonths", 1)).toBe("1 month");
    expect(termValue("status", "waitlist")).toBe("Waitlist");
    expect(termValue("payModel", "rev_share")).toBe("Revenue share");
    expect(termValue("platforms", ["podcast", "newsletter"])).toBe("podcast, newsletter");
    expect(termValue("payMin", null)).toBe("—");
  });
});
