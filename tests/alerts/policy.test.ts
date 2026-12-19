import { describe, expect, it } from "vitest";
import {
  MAX_NEW_PER_USER_PER_PASS,
  capCandidates,
  digestCadences,
  digestFallback,
  emailPlan,
  fasterCadence,
  instantEligible,
  lockedForPlan,
  matchForUser,
  matchScore,
  pickFreeInstant,
  planHasDaily,
  planInstantBatch,
  reasonText,
  wantsEmailToo,
  type FollowRef,
  type MatchCandidate,
  type RuleRef,
  type UserCtx,
} from "@/lib/alerts/policy";
import { EMPTY_FILTERS, type MatchEvent } from "@/lib/alerts/rules";

const now = new Date("2026-12-19T17:00:00Z"); // 12:00 in New York

function ev(over: Partial<MatchEvent> = {}): MatchEvent {
  return {
    id: 1,
    kind: "small_creator",
    brandId: 10,
    parentBrandId: null,
    creatorId: 20,
    programId: null,
    sponsorshipId: 30,
    platform: "podcast",
    categories: ["ai-tools"],
    audienceBand: "nano",
    payoutUsd: null,
    confidence: 90,
    occurredAt: new Date(now.getTime() - 3600_000),
    late: false,
    text: "example",
    ...over,
  };
}

const user = (plan: UserCtx["plan"], over: Partial<UserCtx> = {}): UserCtx => ({ id: "user_1", plan, timezone: "America/New_York", quietStart: 22, quietEnd: 7, ...over });
const rule = (over: Partial<RuleRef> = {}): RuleRef => ({ id: "rl_1", name: "Small pods", filters: { ...EMPTY_FILTERS }, cadence: "instant", ...over });
const follow: FollowRef = { targetType: "brand", targetId: 10, name: "Example Co" };

describe("cadence helpers", () => {
  it("orders cadences and finds the digest a plan falls back to", () => {
    expect(fasterCadence("weekly", "daily")).toBe("daily");
    expect(fasterCadence("instant", "weekly")).toBe("instant");
    expect(digestFallback("free")).toBe("weekly");
    expect(digestFallback("scout")).toBe("daily");
    expect(digestFallback("pro")).toBe("daily");
    expect(planHasDaily("free")).toBe(false);
    expect(planHasDaily("studio")).toBe(true);
  });
});

describe("instantEligible", () => {
  it("needs confidence ≥ 75, a fresh event and no late sponsorship", () => {
    expect(instantEligible(ev(), now)).toBe(true);
    expect(instantEligible(ev({ confidence: 74 }), now)).toBe(false);
    expect(instantEligible(ev({ confidence: 75 }), now)).toBe(true);
    expect(instantEligible(ev({ occurredAt: new Date(now.getTime() - 73 * 3600_000) }), now)).toBe(false);
    expect(instantEligible(ev({ late: true }), now)).toBe(false);
    expect(instantEligible(ev({ late: true, sponsorshipId: null }), now)).toBe(true);
  });
});

describe("matchForUser", () => {
  it("returns null without a matching rule or follow, or for a kind above the plan", () => {
    expect(matchForUser(ev(), user("pro"), [rule({ filters: { ...EMPTY_FILTERS, kinds: ["sponsorship"] } })], [], now)).toBeNull();
    expect(matchForUser(ev(), user("pro"), [], [], now)).toBeNull();
    expect(matchForUser(ev({ kind: "hiring" }), user("scout"), [rule()], [follow], now)).toBeNull();
  });

  it("sends instantly on Pro, caps Free at the weekly digest and Scout rules at daily", () => {
    const pro = matchForUser(ev(), user("pro"), [rule()], [], now)!;
    expect(pro.mode).toBe("instant");
    expect(pro.dueAt).toBe(now);
    expect(pro.reason).toBe("Matches your rule “Small pods”");
    expect(pro.eligible).toBe(true);

    const free = matchForUser(ev(), user("free"), [rule()], [], now)!;
    expect(free.mode).toBe("weekly");
    expect(free.eligible).toBe(true);

    expect(matchForUser(ev(), user("scout"), [rule()], [], now)!.mode).toBe("daily");
    // Scout follows may be instant.
    const scoutFollow = matchForUser(ev(), user("scout"), [rule()], [follow], now)!;
    expect(scoutFollow.mode).toBe("instant");
    expect(scoutFollow.viaFollow).toBe(true);
    expect(scoutFollow.reason).toBe("You follow Example Co · matches your rule “Small pods”");
  });

  it("follows match the brand's parent and creators", () => {
    expect(matchForUser(ev({ brandId: 11, parentBrandId: 10 }), user("pro"), [], [follow], now)).not.toBeNull();
    expect(matchForUser(ev(), user("pro"), [], [{ targetType: "creator", targetId: 20, name: "Pod" }], now)).not.toBeNull();
    expect(matchForUser(ev({ creatorId: null }), user("pro"), [], [{ targetType: "creator", targetId: 20, name: "Pod" }], now)).toBeNull();
  });

  it("downgrades low-confidence or stale events to the digest", () => {
    expect(matchForUser(ev({ confidence: 60 }), user("pro"), [rule()], [], now)!.mode).toBe("daily");
    expect(matchForUser(ev({ late: true }), user("pro"), [rule()], [], now)!.mode).toBe("daily");
  });

  it("holds instant alerts during quiet hours", () => {
    const night = new Date("2026-12-19T04:00:00Z"); // 23:00 New York
    const m = matchForUser(ev({ occurredAt: night }), user("pro"), [rule()], [], night)!;
    expect(m.mode).toBe("instant");
    expect(m.dueAt.toISOString()).toBe("2026-12-19T12:00:00.000Z");
  });

  it("takes the fastest matching rule", () => {
    const m = matchForUser(ev(), user("pro"), [rule({ id: "a", cadence: "weekly" }), rule({ id: "b", name: "Daily", cadence: "daily" })], [], now)!;
    expect(m.mode).toBe("daily");
    expect(m.ruleIds).toEqual(["a", "b"]);
  });
});

describe("reasonText", () => {
  it("names rules and follows briefly", () => {
    expect(reasonText([], [])).toBe("Matches your alerts");
    expect(reasonText(["A", "B"], [])).toBe("Matches your rules “A” and “B”");
    expect(reasonText(["A", "B", "C"], [])).toBe("Matches 3 of your rules");
    expect(reasonText([], ["Example Co", "Example Co"])).toBe("You follow Example Co");
    expect(reasonText(["x".repeat(80)], []).length).toBeLessThan(80);
  });
});

describe("free plan instant", () => {
  const cand = (over: Partial<MatchCandidate>): MatchCandidate => ({ userId: "u", eventId: 1, ruleIds: [], viaFollow: false, reason: "", mode: "weekly", dueAt: now, eligible: true, score: 50, ...over });
  it("picks the most valuable eligible digest-bound match", () => {
    expect(pickFreeInstant([cand({ eventId: 1, score: 40 }), cand({ eventId: 2, score: 70 }), cand({ eventId: 3, score: 90, eligible: false })])?.eventId).toBe(2);
    expect(pickFreeInstant([cand({ eligible: false })])).toBeNull();
    expect(pickFreeInstant([])).toBeNull();
  });
  it("scores programs and follows higher", () => {
    expect(matchScore(ev({ kind: "program_opened", payoutUsd: 1000 }), false)).toBeGreaterThan(matchScore(ev({ kind: "sponsorship" }), false));
    expect(matchScore(ev(), true)).toBe(matchScore(ev(), false) + 10);
  });
});

describe("planInstantBatch", () => {
  it("sends individually, coalesces over 3 or near the cap, demotes at the cap", () => {
    expect(planInstantBatch(1, 0)).toEqual({ kind: "individual" });
    expect(planInstantBatch(3, 0)).toEqual({ kind: "individual" });
    expect(planInstantBatch(4, 0)).toEqual({ kind: "coalesce" });
    expect(planInstantBatch(2, 5)).toEqual({ kind: "coalesce" });
    expect(planInstantBatch(1, 5)).toEqual({ kind: "individual" });
    expect(planInstantBatch(1, 6)).toEqual({ kind: "demote" });
    expect(planInstantBatch(10, 9)).toEqual({ kind: "demote" });
  });
});

describe("channels", () => {
  const phone = { platform: "ios", createdAt: new Date(now.getTime() - 30 * 86_400_000), lastSentAt: new Date(now.getTime() - 3600_000), lastDeliveredAt: new Date(now.getTime() - 3600_000) };
  const desktop = { ...phone, platform: "desktop" };
  it("emails too when asked, for computer-only members, and when phones went quiet", () => {
    expect(wantsEmailToo(false, [phone], now)).toBe(false);
    expect(wantsEmailToo(true, [phone], now)).toBe(true);
    expect(wantsEmailToo(false, [desktop], now)).toBe(true);
    const quiet = { ...phone, lastDeliveredAt: new Date(now.getTime() - 20 * 86_400_000) };
    expect(wantsEmailToo(false, [quiet], now)).toBe(true);
  });
  it("emails what no push reached, all of it when email-too, nothing when opted out", () => {
    expect(emailPlan([1, 2, 3], [3], true, false, false)).toEqual([3]);
    expect(emailPlan([1, 2, 3], [3], true, true, false)).toEqual([1, 2, 3]);
    expect(emailPlan([1, 2], [1, 2], false, true, false)).toEqual([1, 2]);
    expect(emailPlan([1, 2], [1, 2], false, false, true)).toEqual([]);
  });
});

describe("lockedForPlan", () => {
  it("locks Free digest matches for the feed delay, never the instant one or paid plans", () => {
    const created = new Date(now.getTime() - 2 * 86_400_000);
    const l = lockedForPlan("free", { mode: "weekly", createdAt: created }, now);
    expect(l.locked).toBe(true);
    expect(l.unlocksAt?.toISOString()).toBe(new Date(created.getTime() + 7 * 86_400_000).toISOString());
    expect(lockedForPlan("free", { mode: "instant", createdAt: created }, now).locked).toBe(false);
    expect(lockedForPlan("free", { mode: "weekly", createdAt: new Date(now.getTime() - 8 * 86_400_000) }, now).locked).toBe(false);
    expect(lockedForPlan("scout", { mode: "weekly", createdAt: created }, now).locked).toBe(false);
  });
});

describe("digestCadences", () => {
  it("leaves plans with a daily digest alone", () => {
    expect(digestCadences("pro", ["daily"], false)).toEqual({ cadences: ["daily"], moveDailyToWeekly: false });
    expect(digestCadences("scout", ["daily", "weekly"], true)).toEqual({ cadences: ["daily", "weekly"], moveDailyToWeekly: false });
    expect(digestCadences("free", ["weekly"], true)).toEqual({ cadences: ["weekly"], moveDailyToWeekly: false });
  });

  it("moves a downgraded member's daily matches to the weekly digest instead of leaving them pending for good", () => {
    // A trial that ended on a Wednesday: the daily matches move now and go out on Monday.
    expect(digestCadences("free", ["daily"], false)).toEqual({ cadences: [], moveDailyToWeekly: true });
    // On a Monday they go out right away with (or as) the weekly digest.
    expect(digestCadences("free", ["daily"], true)).toEqual({ cadences: ["weekly"], moveDailyToWeekly: true });
    expect(digestCadences("free", ["daily", "weekly"], true)).toEqual({ cadences: ["weekly"], moveDailyToWeekly: true });
  });
});

describe("capCandidates", () => {
  const cand = (userId: string, eventId: number, score: number): MatchCandidate => ({ userId, eventId, ruleIds: [], viaFollow: false, reason: "r", mode: "weekly", dueAt: now, eligible: false, score });

  it("keeps each member's most valuable new matches up to the per-pass cap, across batches", () => {
    const taken = new Map<string, number>();
    const first = capCandidates([cand("a", 1, 10), cand("a", 2, 30), cand("a", 3, 20), cand("b", 1, 5)], taken, 2);
    expect(first.dropped).toBe(1);
    expect(first.keep.filter((c) => c.userId === "a").map((c) => c.eventId).sort()).toEqual([2, 3]);
    expect(first.keep.filter((c) => c.userId === "b")).toHaveLength(1);
    // The next batch of the same pass: "a" has used the cap, "b" has one left.
    const second = capCandidates([cand("a", 4, 99), cand("b", 2, 1), cand("b", 3, 2)], taken, 2);
    expect(second.keep.map((c) => `${c.userId}:${c.eventId}`)).toEqual(["b:3"]);
    expect(second.dropped).toBe(2);
  });

  it("has a generous default", () => {
    expect(MAX_NEW_PER_USER_PER_PASS).toBeGreaterThanOrEqual(100);
    const many = Array.from({ length: 50 }, (_, i) => cand("a", i + 1, i));
    expect(capCandidates(many, new Map()).keep).toHaveLength(50);
  });
});
