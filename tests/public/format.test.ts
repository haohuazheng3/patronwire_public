import { describe, expect, it } from "vitest";
import { fmtCompact, fmtDate, fmtInt, fmtMonth, fmtUsd, hostOf, hueOf, initials, payHeadline, paysCash, plural, safeHref, truncate } from "@/lib/public/format";
import { program } from "./fixtures";

describe("numbers and dates", () => {
  it("formats integers, compact numbers and dollars", () => {
    expect(fmtInt(1234567)).toBe("1,234,567");
    expect(fmtInt(null)).toBe("0");
    expect(fmtCompact(950)).toBe("950");
    expect(fmtUsd(1500)).toBe("$1,500");
    expect(fmtUsd(1.5)).toBe("$1.50");
    expect(fmtUsd(null)).toBe("");
  });

  it("formats dates in UTC", () => {
    expect(fmtDate("2026-12-12T23:30:00Z")).toBe("Dec 12, 2026");
    expect(fmtDate(null)).toBe("");
    expect(fmtMonth("2026-03")).toBe("Mar");
    expect(fmtMonth("2026-03", true)).toContain("2026");
  });

  it("pluralises", () => {
    expect(plural(1, "brand")).toBe("1 brand");
    expect(plural(1200, "brand")).toBe("1,200 brands");
  });
});

describe("payHeadline", () => {
  it("states only the terms the program gives", () => {
    expect(payHeadline(program({ payModel: "cpm", cpmUsd: 1.5, capPerPostUsd: 500 }))).toBe("$1.50 per 1,000 views, up to $500 a post");
    expect(payHeadline(program({ payModel: "cpm" }))).toBe("Pay per view");
    expect(payHeadline(program({ payModel: "rev_share", commissionPct: 30, commissionMonths: 12 }))).toBe("30% commission for 12 months");
    expect(payHeadline(program({ payModel: "rev_share", commissionPct: 22.5 }))).toBe("22.5% commission");
    expect(payHeadline(program({ payModel: "cpa", cpaUsd: 40 }))).toBe("$40 per sale");
    expect(payHeadline(program({ payModel: "cpl", cpaUsd: 5 }))).toBe("$5 per lead");
    expect(payHeadline(program({ payModel: "flat_fee", payMin: 250, payMax: 1500 }))).toBe("$250–$1,500 per post");
    expect(payHeadline(program({ payModel: "flat_fee", payMin: 250 }))).toBe("From $250 per post");
    expect(payHeadline(program({ payModel: "hybrid" }))).toBe("Hybrid");
    expect(payHeadline(program({ payModel: "product_only" }))).toBe("Product / credits only");
    expect(payHeadline(program({ payModel: "unknown" }))).toBe("Terms not stated");
  });

  it("tells cash from credits", () => {
    expect(paysCash(program({ payModel: "cpm" }))).toBe(true);
    expect(paysCash(program({ payModel: "product_only" }))).toBe(false);
    expect(paysCash(program({ payModel: "unknown" }))).toBe(false);
  });
});

describe("strings and urls", () => {
  it("truncates with an ellipsis", () => {
    expect(truncate("hello world", 20)).toBe("hello world");
    expect(truncate("hello world", 6)).toBe("hello…");
    expect(truncate(null, 5)).toBe("");
  });

  it("only allows http(s) links", () => {
    expect(safeHref("https://example.com/a")).toBe("https://example.com/a");
    expect(safeHref("javascript:alert(1)")).toBeNull();
    expect(safeHref("data:text/html,hi")).toBeNull();
    expect(safeHref("not a url")).toBeNull();
    expect(safeHref(null)).toBeNull();
  });

  it("shows hosts without www", () => {
    expect(hostOf("https://www.example.com/x")).toBe("example.com");
    expect(hostOf("garbage")).toBe("garbage");
  });

  it("derives stable hues and initials", () => {
    expect(hueOf("example.com")).toBe(hueOf("example.com"));
    expect(hueOf("a")).toBeGreaterThanOrEqual(0);
    expect(hueOf("a")).toBeLessThan(360);
    expect(initials("Example Brand")).toBe("EB");
    expect(initials("notion.so")).toBe("NS");
    expect(initials("Acme")).toBe("A");
    expect(initials("!!!")).toBe("?");
  });
});
