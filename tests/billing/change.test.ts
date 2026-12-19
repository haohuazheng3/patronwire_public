import { describe, expect, it } from "vitest";
import { changeTiming, monthsFree, pickLabel, planPrice, shortDate, usd, yearlyPerMonth } from "@/lib/billing/change";
import { mergeStatus } from "@/lib/billing/status";
import { PAID_PLANS, PLANS } from "@/lib/plans";

describe("changeTiming", () => {
  it("starts upgrades now and downgrades at the period end", () => {
    expect(changeTiming({ plan: "scout", interval: "month" }, { plan: "pro", interval: "month" })).toBe("now");
    expect(changeTiming({ plan: "scout", interval: "year" }, { plan: "studio", interval: "year" })).toBe("now");
    expect(changeTiming({ plan: "studio", interval: "month" }, { plan: "scout", interval: "month" })).toBe("period_end");
    expect(changeTiming({ plan: "pro", interval: "year" }, { plan: "scout", interval: "year" })).toBe("period_end");
  });
  it("switches monthly → yearly now, whatever the plan", () => {
    expect(changeTiming({ plan: "pro", interval: "month" }, { plan: "pro", interval: "year" })).toBe("now");
    expect(changeTiming({ plan: "studio", interval: "month" }, { plan: "scout", interval: "year" })).toBe("now");
  });
  it("never moves yearly → monthly in place", () => {
    expect(changeTiming({ plan: "pro", interval: "year" }, { plan: "pro", interval: "month" })).toBe("unsupported");
    expect(changeTiming({ plan: "scout", interval: "year" }, { plan: "studio", interval: "month" })).toBe("unsupported");
  });
  it("knows the current plan, and undoing a waiting downgrade", () => {
    expect(changeTiming({ plan: "pro", interval: "month" }, { plan: "pro", interval: "month" })).toBe("same");
    expect(changeTiming({ plan: "pro", interval: "month" }, { plan: "pro", interval: "month" }, "scout")).toBe("undo");
  });
});

describe("price display", () => {
  it("formats dollars", () => {
    expect(usd(10)).toBe("$10");
    expect(usd(8.33)).toBe("$8.33");
    expect(usd(1200)).toBe("$1,200");
  });
  it("derives yearly savings from plans.ts", () => {
    for (const p of PAID_PLANS) {
      expect(monthsFree(p)).toBe(Math.round((PLANS[p].monthly * 12 - PLANS[p].yearly) / PLANS[p].monthly));
      expect(yearlyPerMonth(p)).toBeLessThanOrEqual(PLANS[p].yearly / 12);
      expect(planPrice(p, "month")).toBe(PLANS[p].monthly);
      expect(planPrice(p, "year")).toBe(PLANS[p].yearly);
    }
    expect(monthsFree("pro")).toBe(2);
    expect(yearlyPerMonth("scout")).toBe(8.33);
  });
  it("labels picks and dates", () => {
    expect(pickLabel({ plan: "studio", interval: "year" })).toBe("Studio (yearly)");
    expect(shortDate("2027-01-19T12:00:00Z")).toBe("Jan 19, 2027");
    expect(shortDate(null)).toBeNull();
    expect(shortDate("not a date")).toBeNull();
  });
});

describe("mergeStatus (out-of-order webhooks)", () => {
  it("takes the incoming status normally", () => {
    expect(mergeStatus(null, "incomplete")).toBe("incomplete");
    expect(mergeStatus("incomplete", "active")).toBe("active");
    expect(mergeStatus("active", "past_due")).toBe("past_due");
    expect(mergeStatus("past_due", "active")).toBe("active");
    expect(mergeStatus("active", "canceled")).toBe("canceled");
  });
  it("never falls back to incomplete once live", () => {
    expect(mergeStatus("active", "incomplete")).toBe("active");
    expect(mergeStatus("trialing", "incomplete")).toBe("trialing");
  });
  it("keeps terminal states", () => {
    expect(mergeStatus("canceled", "active")).toBe("canceled");
    expect(mergeStatus("incomplete_expired", "active")).toBe("incomplete_expired");
    expect(mergeStatus("incomplete", "incomplete_expired")).toBe("incomplete_expired");
  });
});
