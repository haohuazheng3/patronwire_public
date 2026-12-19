import { describe, expect, it } from "vitest";
import { MATCH_RETENTION_DAYS, PRUNE_EVERY_MS, pruneDue } from "@/lib/alerts/prune";

describe("matches retention", () => {
  const now = Date.parse("2026-12-19T04:07:00Z");

  it("runs once a day from the hourly cycle: the first cycle 20 h after the last run", () => {
    expect(pruneDue(null, now)).toBe(true);
    expect(pruneDue(now - PRUNE_EVERY_MS, now)).toBe(true);
    expect(pruneDue(now - 24 * 3_600_000, now)).toBe(true);
    expect(pruneDue(now - 3_600_000, now)).toBe(false);
    expect(pruneDue(now - PRUNE_EVERY_MS + 1, now)).toBe(false);
  });

  it("does not stall on a broken or future timestamp", () => {
    expect(pruneDue(Number.NaN, now)).toBe(true);
    expect(pruneDue(now + 10 * 86_400_000, now)).toBe(true);
  });

  it("keeps half a year of history", () => {
    expect(MATCH_RETENTION_DAYS).toBe(180);
  });
});
