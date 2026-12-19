import { describe, expect, it } from "vitest";
import { compareRows, cellText, fastest, historyText } from "@/lib/billing/compare";
import { pricingFaq } from "@/lib/billing/faq";
import { faqLd, ldJson, productLd } from "@/lib/billing/ld";
import { PLANS, PLAN_ORDER, REFUND_DAYS, type PlanLimits } from "@/lib/plans";

describe("comparison table", () => {
  const rows = compareRows();
  it("has one row per plan limit, with a cell for every plan", () => {
    expect(rows.map((r) => r.key).sort()).toEqual((Object.keys(PLANS.free.limits) as (keyof PlanLimits)[]).sort());
    for (const r of rows) for (const p of PLAN_ORDER) expect(r.cells[p]).toBeDefined();
  });
  it("renders limits honestly from plans.ts", () => {
    const row = (k: keyof PlanLimits) => rows.find((r) => r.key === k)!;
    expect(cellText(row("feedDelayDays").cells.free)).toBe(`${PLANS.free.limits.feedDelayDays} days late`);
    expect(cellText(row("feedDelayDays").cells.pro)).toBe("Live");
    expect(cellText(row("webhooks").cells.free)).toBe("Not included");
    expect(cellText(row("webhooks").cells.studio)).toBe(PLANS.studio.limits.webhooks ? "Included" : "Not included");
  });
  it("formats cadences and history", () => {
    expect(fastest(["weekly", "instant", "daily"])).toBe("Instant");
    expect(fastest(["weekly"])).toBe("Weekly digest");
    expect(fastest([])).toBe("—");
    expect(historyText(null)).toBe("Everything we have");
    expect(historyText(365)).toBe("12 months");
    expect(historyText(730)).toBe("24 months");
    expect(historyText(90)).toBe("90 days");
  });
});

describe("billing FAQ", () => {
  const faq = pricingFaq(7);
  it("states the trial, refund window and prices from the source of truth", () => {
    const all = faq.map((f) => `${f.q} ${f.a}`).join("\n");
    expect(all).toContain("7 days");
    expect(all).toContain(`${REFUND_DAYS} days`);
    expect(all).toContain(`$${PLANS.pro.monthly}`);
    expect(new Set(faq.map((f) => f.q)).size).toBe(faq.length);
  });
  it("feeds the FAQPage JSON-LD unchanged", () => {
    const ld = faqLd(faq);
    expect(ld["@type"]).toBe("FAQPage");
    expect(ld.mainEntity).toHaveLength(faq.length);
    expect(ld.mainEntity[0]).toEqual({ "@type": "Question", name: faq[0].q, acceptedAnswer: { "@type": "Answer", text: faq[0].a } });
  });
});

describe("Product JSON-LD", () => {
  it("lists Free plus every paid plan monthly and yearly, at plans.ts prices", () => {
    const ld = productLd("https://patronwire.com", "x");
    expect(ld.offers).toHaveLength(1 + 3 * 2);
    const prices = ld.offers.map((o) => o.price);
    expect(prices).toContain("0.00");
    expect(prices).toContain(PLANS.scout.monthly.toFixed(2));
    expect(prices).toContain(PLANS.studio.yearly.toFixed(2));
    for (const o of ld.offers) expect(o.priceCurrency).toBe("USD");
  });
  it("cannot break out of its script tag", () => {
    expect(ldJson({ a: "</script><script>alert(1)</script>" })).not.toContain("</script>");
  });
});
