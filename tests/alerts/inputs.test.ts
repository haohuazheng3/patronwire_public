import { describe, expect, it } from "vitest";
import { DealCreate, DealPatch, dealIdForMatch, stageStamps } from "@/lib/alerts/dealInput";
import { ProfileInput, ProfilePatch, bandOf, fastestRuleCadence, nearbyBands, starterRule } from "@/lib/alerts/outlets";
import { RuleBody, RulePatch, checkRuleForPlan } from "@/lib/alerts/ruleInput";

const now = new Date("2026-12-19T12:00:00Z");

describe("rule bodies", () => {
  it("defaults cadence on create but never on edit", () => {
    expect(RuleBody.parse({ name: "x", filters: {} }).cadence).toBe("instant");
    const patch = RulePatch.parse({ paused: true });
    expect(patch).toEqual({ paused: true });
    expect("cadence" in patch).toBe(false);
    expect(RulePatch.safeParse({}).success).toBe(false);
  });

  it("refuses kinds above the plan, keeps kinds the rule already had, caps cadence at send time", () => {
    const bad = checkRuleForPlan("free", { kinds: ["brand_new"] }, "instant");
    expect(bad).toEqual({ ok: false, detail: "“New sponsor” alerts need the Scout plan" });
    const kept = checkRuleForPlan("free", { kinds: ["brand_new", "sponsorship"] }, "instant", ["brand_new"]);
    expect(kept.ok).toBe(true);
    const ok = checkRuleForPlan("free", { kinds: ["sponsorship"] }, "instant");
    expect(ok).toMatchObject({ ok: true, cadence: "instant", effectiveCadence: "weekly" });
    expect(checkRuleForPlan("scout", {}, "instant")).toMatchObject({ ok: true, effectiveCadence: "daily" });
    expect(checkRuleForPlan("pro", { kinds: ["nope"] }, "daily").ok).toBe(false);
  });
});

describe("outlets", () => {
  it("validates profiles and keeps edits from wiping untouched fields", () => {
    expect(ProfileInput.parse({ platform: "podcast" }).categories).toEqual([]);
    expect(ProfileInput.safeParse({ platform: "podcast", url: "javascript:alert(1)" }).success).toBe(false);
    expect(ProfileInput.safeParse({ platform: "myspace" }).success).toBe(false);
    expect(ProfilePatch.parse({ name: "Pod" })).toEqual({ name: "Pod" });
  });

  it("derives the size band and its neighbours", () => {
    expect(bandOf({ audience: 4200 })).toBe("nano");
    expect(bandOf({ audience: 250_000 })).toBe("mid");
    expect(bandOf({ audienceBand: "macro" })).toBe("macro");
    expect(bandOf({})).toBeNull();
    expect(nearbyBands("nano")).toEqual(["nano", "micro"]);
    expect(nearbyBands("mid")).toEqual(["micro", "mid", "macro"]);
    expect(nearbyBands("mega")).toEqual(["macro", "mega"]);
    expect(nearbyBands(null)).toEqual(["nano", "micro"]);
  });

  it("builds the starter rule within the plan", () => {
    expect(fastestRuleCadence("free")).toBe("weekly");
    expect(fastestRuleCadence("scout")).toBe("daily");
    expect(fastestRuleCadence("pro")).toBe("instant");
    const free = starterRule({ plan: "free", categories: ["ai-tools"], platform: "podcast", band: "micro" });
    expect(free.name).toBe("Brands sponsoring creators in your niche");
    expect(free.filters.kinds).toEqual(["small_creator", "sponsorship", "program_opened"]);
    // No size filter: podcast/newsletter sizes are unknown, and a band filter would drop them all.
    expect(free.filters.bands).toEqual([]);
    expect(free.filters.categories).toEqual(["ai-tools"]);
    expect(free.cadence).toBe("weekly");
    const pro = starterRule({ plan: "pro", categories: [], platform: null, band: null });
    expect(pro.filters.kinds).toContain("brand_new");
    expect(pro.filters.kinds).toContain("campaign_new");
    expect(pro.cadence).toBe("instant");
  });
});

describe("deals", () => {
  it("validates bodies", () => {
    expect(DealCreate.safeParse({ brandName: "" }).success).toBe(false);
    expect(DealCreate.safeParse({ brandName: "Example Co", contactUrl: "mailto:partnerships@example.com" }).success).toBe(true);
    expect(DealCreate.safeParse({ brandName: "Example Co", contactUrl: "ftp://x" }).success).toBe(false);
    expect(DealPatch.safeParse({}).success).toBe(false);
    expect(DealPatch.parse({ stage: "paid" })).toEqual({ stage: "paid" });
  });

  it("stamps first contact and closing, and reopens cleanly", () => {
    expect(stageStamps(null, "to_contact", now)).toEqual({ contactedAt: null, closedAt: null });
    expect(stageStamps(null, "contacted", now)).toEqual({ contactedAt: now, closedAt: null });
    const earlier = new Date("2026-12-01T00:00:00Z");
    expect(stageStamps({ stage: "contacted", contactedAt: earlier, closedAt: null }, "signed", now)).toEqual({ contactedAt: earlier, closedAt: now });
    expect(stageStamps({ stage: "signed", contactedAt: earlier, closedAt: earlier }, "paid", now)).toEqual({ contactedAt: earlier, closedAt: earlier });
    expect(stageStamps({ stage: "lost", contactedAt: earlier, closedAt: earlier }, "negotiating", now)).toEqual({ contactedAt: earlier, closedAt: null });
    expect(stageStamps({ stage: "to_contact", contactedAt: null, closedAt: null }, "lost", now)).toEqual({ contactedAt: null, closedAt: now });
  });
});

describe("pitched deals", () => {
  it("derive one id per match, so a double tap conflicts instead of adding a second deal", () => {
    expect(dealIdForMatch(123)).toBe(dealIdForMatch(123));
    expect(dealIdForMatch(123)).not.toBe(dealIdForMatch(124));
    expect(dealIdForMatch(123).startsWith("dl_")).toBe(true);
  });
});
