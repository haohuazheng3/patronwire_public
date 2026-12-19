import { describe, expect, it } from "vitest";
import { EMPTY_FILTERS, describeFilters, effectiveIds, isProgramEvent, kindAllowed, kindsForPlan, parseFilters, readFilters, ruleMatchesEvent, type MatchEvent, type RuleFilters } from "@/lib/alerts/rules";

const now = new Date("2026-12-19T12:00:00Z");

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
    occurredAt: now,
    late: false,
    text: "example sponsors a small productivity podcast",
    ...over,
  };
}

const f = (over: Partial<RuleFilters> = {}): RuleFilters => ({ ...EMPTY_FILTERS, ...over });

describe("rule filters", () => {
  it("validates and de-duplicates", () => {
    const out = parseFilters({ kinds: ["sponsorship", "sponsorship"], keywords: ["AI", "ai", "Example Co"], minPayoutUsd: 0 });
    expect(out.kinds).toEqual(["sponsorship"]);
    expect(out.keywords).toEqual(["ai", "example co"]);
    expect(out.minPayoutUsd).toBeNull();
    expect(parseFilters(undefined)).toEqual(EMPTY_FILTERS);
    expect(() => parseFilters({ kinds: ["made_up"] })).toThrow();
    expect(() => parseFilters({ categories: ["not-a-niche"] })).toThrow();
  });

  it("reads stored filters leniently", () => {
    const out = readFilters({ kinds: ["sponsorship", "bogus"], categories: ["ai-tools", "nope"], brandIds: [1, -2, "x"], keywords: ["  AI  ", "a"], minPayoutUsd: "250" });
    expect(out).toEqual({ ...EMPTY_FILTERS, kinds: ["sponsorship"], categories: ["ai-tools"], brandIds: [1], keywords: ["ai"], minPayoutUsd: 250 });
    expect(readFilters(null)).toEqual(EMPTY_FILTERS);
  });

  it("gates kinds by plan", () => {
    expect(kindAllowed("free", "sponsorship")).toBe(true);
    expect(kindAllowed("free", "brand_new")).toBe(false);
    expect(kindAllowed("scout", "brand_new")).toBe(true);
    expect(kindAllowed("scout", "hiring")).toBe(false);
    expect(kindAllowed("pro", "hiring")).toBe(true);
    expect(kindAllowed("studio", "nonsense")).toBe(false);
    expect(kindsForPlan("free").sort()).toEqual(["program_opened", "small_creator", "sponsorship"]);
    expect(kindsForPlan("studio").length).toBeGreaterThan(kindsForPlan("scout").length);
  });
});

describe("ruleMatchesEvent", () => {
  it("matches everything with empty filters", () => {
    expect(ruleMatchesEvent(EMPTY_FILTERS, ev())).toBe(true);
  });

  it("filters by kind, niche, platform and size", () => {
    expect(ruleMatchesEvent(f({ kinds: ["sponsorship"] }), ev())).toBe(false);
    expect(ruleMatchesEvent(f({ categories: ["vpn-security"] }), ev())).toBe(false);
    expect(ruleMatchesEvent(f({ categories: ["ai-tools", "vpn-security"] }), ev())).toBe(true);
    expect(ruleMatchesEvent(f({ categories: ["ai-tools"] }), ev({ categories: [] }))).toBe(false);
    expect(ruleMatchesEvent(f({ platforms: ["youtube"] }), ev())).toBe(false);
    expect(ruleMatchesEvent(f({ platforms: ["youtube"] }), ev({ platform: null }))).toBe(true);
    expect(ruleMatchesEvent(f({ bands: ["micro"] }), ev())).toBe(false);
    expect(ruleMatchesEvent(f({ bands: ["micro"] }), ev({ creatorId: null, audienceBand: null }))).toBe(true);
    expect(ruleMatchesEvent(f({ bands: ["nano"] }), ev({ audienceBand: null }))).toBe(false);
  });

  it("matches a brand or its parent, and creators", () => {
    expect(ruleMatchesEvent(f({ brandIds: [10] }), ev())).toBe(true);
    expect(ruleMatchesEvent(f({ brandIds: [99] }), ev({ parentBrandId: 99 }))).toBe(true);
    expect(ruleMatchesEvent(f({ brandIds: [99] }), ev())).toBe(false);
    expect(ruleMatchesEvent(f({ creatorIds: [20] }), ev())).toBe(true);
    expect(ruleMatchesEvent(f({ creatorIds: [20] }), ev({ creatorId: null }))).toBe(false);
  });

  it("matches keywords and minimum payout (programs only)", () => {
    expect(ruleMatchesEvent(f({ keywords: ["productivity"] }), ev())).toBe(true);
    expect(ruleMatchesEvent(f({ keywords: ["gaming"] }), ev())).toBe(false);
    const program = ev({ kind: "program_opened", programId: 5, creatorId: null, sponsorshipId: null, payoutUsd: 300 });
    expect(isProgramEvent(program)).toBe(true);
    expect(isProgramEvent(ev())).toBe(false);
    expect(ruleMatchesEvent(f({ minPayoutUsd: 250 }), program)).toBe(true);
    expect(ruleMatchesEvent(f({ minPayoutUsd: 500 }), program)).toBe(false);
    expect(ruleMatchesEvent(f({ minPayoutUsd: 100 }), { ...program, payoutUsd: null })).toBe(false);
    expect(ruleMatchesEvent(f({ minPayoutUsd: 500 }), ev())).toBe(true);
  });
});

describe("effectiveIds (downgrades keep the oldest)", () => {
  const rows = [
    { id: "c", createdAt: new Date("2026-03-01") },
    { id: "a", createdAt: new Date("2026-01-01") },
    { id: "b", createdAt: new Date("2026-01-01") },
    { id: "d", createdAt: new Date("2026-04-01") },
  ];
  it("keeps the oldest N, ties broken by id", () => {
    expect([...effectiveIds(rows, 2)].sort()).toEqual(["a", "b"]);
    expect([...effectiveIds(rows, 3)].sort()).toEqual(["a", "b", "c"]);
    expect(effectiveIds(rows, 0).size).toBe(0);
    expect(effectiveIds(rows, Number.POSITIVE_INFINITY).size).toBe(4);
  });
});

describe("describeFilters", () => {
  it("summarises a rule in one line", () => {
    expect(describeFilters(EMPTY_FILTERS)).toBe("Every alert type");
    const s = describeFilters(f({ kinds: ["small_creator"], categories: ["ai-tools"], bands: ["nano"], keywords: ["example"], minPayoutUsd: 1500 }));
    expect(s).toContain("Pays creators under 100k");
    expect(s).toContain("AI tools");
    expect(s).toContain("Under 10k");
    expect(s).toContain("“example”");
    expect(s).toContain("$1,500+ programs");
  });
});
