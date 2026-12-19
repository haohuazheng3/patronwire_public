import { describe, expect, it } from "vitest";
import { isDisclosed, isInferred, rowLabels } from "@/lib/public/disclosure";
import { row } from "./fixtures";

describe("disclosed vs inferred", () => {
  it("a paid-UTM link with a promo code is inferred even above the public threshold (no written disclosure)", () => {
    const r = row({ kind: "paid", confidence: 70, signals: ["link", "promo_code", "utm_paid"] });
    expect(isDisclosed(r)).toBe(false);
    expect(isInferred(r)).toBe(true);
    const l = rowLabels(r);
    expect(l.kind).toBe("Likely sponsorship");
    expect(l.inferred).toMatch(/no written disclosure/);
  });

  it("a sponsor section or a disclosure phrase is disclosed", () => {
    expect(rowLabels(row({ kind: "paid", confidence: 65, signals: ["header_block", "name_match"] }))).toEqual({ kind: "Paid sponsorship", inferred: null });
    expect(isDisclosed(row({ signals: ["disclosure", "link"] }))).toBe(true);
    expect(isDisclosed(row({ signals: ["chapter"] }))).toBe(true);
    expect(isDisclosed(row({ kind: "affiliate", signals: ["affiliate_disclosure", "affiliate_network", "link"] }))).toBe(true);
  });

  it("a platform's paid label counts as disclosed", () => {
    expect(isDisclosed(row({ kind: "declared", signals: [] }))).toBe(true);
    expect(isDisclosed(row({ kind: "paid", signals: ["flag", "link"] }))).toBe(true);
  });

  it("a disclosed row below the public threshold is still inferred, with the score as the reason", () => {
    const l = rowLabels(row({ kind: "paid", confidence: 58, signals: ["header_block"] }));
    expect(l.kind).toBe("Likely sponsorship");
    expect(l.inferred).toMatch(/58\/100/);
  });

  it("keeps the kind name for non-paid kinds", () => {
    expect(rowLabels(row({ kind: "affiliate", confidence: 80, signals: ["affiliate_network", "link"] })).kind).toBe("Affiliate");
  });
});
