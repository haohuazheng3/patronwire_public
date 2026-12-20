import { describe, expect, it } from "vitest";
import { LAPSE_GRACE_MS, grantingSubscription, lapsed } from "@/lib/entitlements";

const now = Date.parse("2026-12-20T12:00:00Z");
const day = 86_400_000;
const sub = (id: string, plan: string, endsInDays: number | null, updatedDaysAgo = 1) => ({
  id,
  plan,
  status: "active",
  currentPeriodEnd: endsInDays === null ? null : new Date(now + endsInDays * day),
  updatedAt: new Date(now - updatedDaysAgo * day),
});

describe("a subscription whose paid period ended long ago grants nothing", () => {
  it("three days of grace, then the row is treated as no subscription", () => {
    expect(LAPSE_GRACE_MS).toBe(3 * day);
    expect(lapsed(sub("s", "pro", 10), now)).toBe(false);
    expect(lapsed(sub("s", "pro", 0), now)).toBe(false);
    // A renewal event a day or two late must not switch a paying member off.
    expect(lapsed(sub("s", "pro", -1), now)).toBe(false);
    expect(lapsed(sub("s", "pro", -2.9), now)).toBe(false);
    expect(lapsed({ currentPeriodEnd: new Date(now - LAPSE_GRACE_MS) }, now)).toBe(false);
    expect(lapsed({ currentPeriodEnd: new Date(now - LAPSE_GRACE_MS - 1) }, now)).toBe(true);
    expect(lapsed(sub("s", "pro", -30), now)).toBe(true);
  });

  it("does not judge a row with no period end", () => {
    expect(lapsed(sub("s", "pro", null), now)).toBe(false);
  });

  it("applies to every live status alike (active, trialing, past_due)", () => {
    for (const status of ["active", "trialing", "past_due"]) {
      const stale = { ...sub("s", "pro", -10), status };
      const fresh = { ...sub("s", "pro", 10), status };
      expect(grantingSubscription([stale], now), status).toBeNull();
      expect(grantingSubscription([fresh], now)?.id, status).toBe("s");
    }
  });

  it("a webhook-less mirror: the plan stops by itself once the period is well over", () => {
    const row = sub("sub_lost", "studio", 20);
    expect(grantingSubscription([row], now)?.id).toBe("sub_lost");
    // 24 days later no event has moved the row: the period ended 4 days ago.
    expect(grantingSubscription([row], now + 24 * day)).toBeNull();
    // Within the grace it still grants.
    expect(grantingSubscription([row], now + 22 * day)?.id).toBe("sub_lost");
  });

  it("a lapsed higher plan does not outrank a current lower one", () => {
    const rows = [sub("sub_studio_stale", "studio", -40), sub("sub_scout", "scout", 12)];
    expect(grantingSubscription(rows, now)?.id).toBe("sub_scout");
  });

  it("among current rows the highest plan still wins, the newest update breaking a tie", () => {
    expect(grantingSubscription([sub("a", "scout", 5), sub("b", "studio", 5), sub("c", "pro", 5)], now)?.id).toBe("b");
    expect(grantingSubscription([sub("old", "pro", 5, 9), sub("new", "pro", 5, 1)], now)?.id).toBe("new");
    expect(grantingSubscription([], now)).toBeNull();
  });
});
