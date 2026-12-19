import { describe, expect, it } from "vitest";
import { instantVerdict, isFreeInstant, standingCadence, type UserSources } from "@/lib/alerts/standing";

const t = (s: string) => new Date(`2026-12-${s}T00:00:00Z`);
const ev = { brandId: 10, parentBrandId: 11, creatorId: 20 };

describe("standingCadence", () => {
  const src: UserSources = {
    rules: [
      { id: "r1", cadence: "instant", createdAt: t("01") },
      { id: "r2", cadence: "weekly", createdAt: t("02") },
    ],
    follows: [{ targetType: "brand", targetId: 11, createdAt: t("01") }],
  };

  it("keeps the fastest cadence a still-active rule asks for, capped by the plan", () => {
    expect(standingCadence("pro", { ruleIds: ["r1"], viaFollow: false }, src, ev, "sponsorship")).toBe("instant");
    expect(standingCadence("pro", { ruleIds: ["r2"], viaFollow: false }, src, ev, "sponsorship")).toBe("weekly");
    // Scout rules are daily at most; Free rules weekly.
    expect(standingCadence("scout", { ruleIds: ["r1"], viaFollow: false }, src, ev, "sponsorship")).toBe("daily");
    expect(standingCadence("free", { ruleIds: ["r1"], viaFollow: false }, src, ev, "sponsorship")).toBe("weekly");
  });

  it("is null when the rule was deleted or paused since (it is no longer among the active rules)", () => {
    expect(standingCadence("pro", { ruleIds: ["gone"], viaFollow: false }, src, ev, "sponsorship")).toBeNull();
    expect(standingCadence("pro", { ruleIds: ["r1"], viaFollow: false }, { rules: [], follows: [] }, ev, "sponsorship")).toBeNull();
  });

  it("ignores rules over the plan's rule limit (after a downgrade only the oldest stay in force)", () => {
    // Free keeps 1 rule: r1 (oldest). r2 no longer stands.
    expect(standingCadence("free", { ruleIds: ["r2"], viaFollow: false }, src, ev, "sponsorship")).toBeNull();
  });

  it("checks that a follow still covers the event's brand, parent brand or creator", () => {
    expect(standingCadence("scout", { ruleIds: [], viaFollow: true }, src, ev, "sponsorship")).toBe("instant");
    expect(standingCadence("scout", { ruleIds: [], viaFollow: true }, src, { brandId: 99, parentBrandId: null, creatorId: null }, "sponsorship")).toBeNull();
    expect(standingCadence("scout", { ruleIds: [], viaFollow: true }, { rules: [], follows: [] }, ev, "sponsorship")).toBeNull();
    const creatorFollow: UserSources = { rules: [], follows: [{ targetType: "creator", targetId: 20, createdAt: t("01") }] };
    expect(standingCadence("pro", { ruleIds: [], viaFollow: true }, creatorFollow, ev, "sponsorship")).toBe("instant");
    // Free follows are weekly.
    expect(standingCadence("free", { ruleIds: [], viaFollow: true }, creatorFollow, ev, "sponsorship")).toBe("weekly");
  });

  it("is null for an event kind the plan in force no longer includes (a Pro trial that ended)", () => {
    expect(standingCadence("pro", { ruleIds: ["r1"], viaFollow: false }, src, ev, "hiring")).toBe("instant");
    expect(standingCadence("free", { ruleIds: ["r1"], viaFollow: false }, src, ev, "hiring")).toBeNull();
    expect(standingCadence("pro", { ruleIds: ["r1"], viaFollow: false }, src, ev, "not_a_kind")).toBeNull();
  });

  it("a follow and a rule together: the faster one", () => {
    expect(standingCadence("scout", { ruleIds: ["r2"], viaFollow: true }, src, ev, "sponsorship")).toBe("instant");
  });
});

describe("instantVerdict", () => {
  it("sends, demotes to the digest or skips", () => {
    expect(instantVerdict("instant", false)).toEqual({ kind: "send" });
    expect(instantVerdict("weekly", false)).toEqual({ kind: "demote", mode: "weekly" });
    expect(instantVerdict("daily", false)).toEqual({ kind: "demote", mode: "daily" });
    expect(instantVerdict(null, false)).toEqual({ kind: "skip" });
    expect(instantVerdict(null, true)).toEqual({ kind: "skip" });
  });

  it("lets the free plan's monthly instant alert go out as granted", () => {
    expect(instantVerdict("weekly", true)).toEqual({ kind: "send" });
  });
});

describe("isFreeInstant", () => {
  const at = new Date("2026-12-19T10:07:03.120Z");
  it("recognises the match written in the same pass as free_instant_used_at", () => {
    expect(isFreeInstant(at, new Date(at.getTime()))).toBe(true);
    expect(isFreeInstant(at, new Date(at.getTime() + 1))).toBe(false);
    expect(isFreeInstant(at, null)).toBe(false);
  });

  it("a member who upgraded while their free instant alert waited for quiet hours still gets it at once", () => {
    // Free → Pro overnight: the rule (stored weekly on Free) stands as weekly under Pro, but the match was granted as
    // the month's instant alert, so it goes out rather than dropping to next week's digest.
    const weeklyRule: UserSources = { rules: [{ id: "r1", cadence: "weekly", createdAt: t("01") }], follows: [] };
    const standing = standingCadence("pro", { ruleIds: ["r1"], viaFollow: false }, weeklyRule, ev, "sponsorship");
    expect(standing).toBe("weekly");
    expect(instantVerdict(standing, isFreeInstant(at, at))).toEqual({ kind: "send" });
  });
});
