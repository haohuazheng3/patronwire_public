import { describe, expect, it } from "vitest";
import { digestDue, inQuietHours, isValidTimeZone, isoWeekKey, localDateKey, localParts, monthKey, periodKey, quietDueAt, safeZone, zonedTimeToUtc } from "@/lib/alerts/time";

describe("time zones", () => {
  it("accepts IANA zones and replaces anything else with the default", () => {
    expect(isValidTimeZone("Europe/Berlin")).toBe(true);
    expect(isValidTimeZone("Not/AZone")).toBe(false);
    expect(isValidTimeZone("")).toBe(false);
    expect(isValidTimeZone(42)).toBe(false);
    expect(safeZone("Mars/Olympus")).toBe("America/New_York");
    expect(safeZone("Asia/Tokyo")).toBe("Asia/Tokyo");
  });

  it("reads the local wall clock and ISO weekday", () => {
    // 2026-12-21 is a Monday. 03:30 UTC = Sunday 22:30 in New York (EST, UTC−5).
    const p = localParts(new Date("2026-12-21T03:30:00Z"), "America/New_York");
    expect(p).toMatchObject({ year: 2026, month: 12, day: 20, hour: 22, minute: 30, weekday: 7 });
    expect(localParts(new Date("2026-12-21T03:30:00Z"), "Asia/Tokyo")).toMatchObject({ day: 21, hour: 12, weekday: 1 });
  });

  it("converts a local wall time to UTC, across DST", () => {
    expect(zonedTimeToUtc(2026, 12, 19, 9, 0, "America/New_York").toISOString()).toBe("2026-12-19T14:00:00.000Z");
    expect(zonedTimeToUtc(2026, 7, 1, 9, 0, "America/New_York").toISOString()).toBe("2026-07-01T13:00:00.000Z");
    expect(zonedTimeToUtc(2026, 7, 1, 9, 0, "Asia/Kolkata").toISOString()).toBe("2026-07-01T03:30:00.000Z");
    // 2026-03-08 02:30 does not exist in New York (spring forward): it moves forward, past the jump.
    const skipped = zonedTimeToUtc(2026, 3, 8, 2, 30, "America/New_York");
    expect(localParts(skipped, "America/New_York")).toMatchObject({ hour: 3, minute: 30 });
    expect(skipped.toISOString()).toBe("2026-03-08T07:30:00.000Z");
    // East of UTC too (Berlin skips 02:00–03:00 on 2027-03-28).
    expect(localParts(zonedTimeToUtc(2027, 3, 28, 2, 0, "Europe/Berlin"), "Europe/Berlin")).toMatchObject({ hour: 3, minute: 0 });
    // The repeated hour of a fall-back night still converts to a real instant of that wall time.
    expect(localParts(zonedTimeToUtc(2026, 11, 1, 1, 30, "America/New_York"), "America/New_York")).toMatchObject({ hour: 1, minute: 30 });
  });
});

describe("quiet hours", () => {
  it("handles plain ranges, ranges across midnight and none", () => {
    expect(inQuietHours(23, 22, 7)).toBe(true);
    expect(inQuietHours(3, 22, 7)).toBe(true);
    expect(inQuietHours(7, 22, 7)).toBe(false);
    expect(inQuietHours(12, 22, 7)).toBe(false);
    expect(inQuietHours(13, 12, 14)).toBe(true);
    expect(inQuietHours(14, 12, 14)).toBe(false);
    expect(inQuietHours(5, 8, 8)).toBe(false);
  });

  it("moves an alert found at night to the end of quiet hours, in the member's zone", () => {
    // 04:00 UTC = 23:00 New York → due 07:00 New York next day = 12:00 UTC.
    expect(quietDueAt(new Date("2026-12-19T04:00:00Z"), "America/New_York", 22, 7).toISOString()).toBe("2026-12-19T12:00:00.000Z");
    // 08:00 UTC = 03:00 New York (after midnight) → 07:00 same local day.
    expect(quietDueAt(new Date("2026-12-19T08:00:00Z"), "America/New_York", 22, 7).toISOString()).toBe("2026-12-19T12:00:00.000Z");
    // Daytime: now.
    const noon = new Date("2026-12-19T17:00:00Z");
    expect(quietDueAt(noon, "America/New_York", 22, 7)).toBe(noon);
    // No quiet hours.
    const night = new Date("2026-12-19T06:00:00Z");
    expect(quietDueAt(night, "America/New_York", 0, 0)).toBe(night);
  });

  it("never ends quiet hours early on a spring-forward night when quietEnd is the skipped hour", () => {
    // 2027-03-14 05:30 UTC = 00:30 EST in New York; 02:00 does not exist that night (01:59 EST → 03:00 EDT).
    const due = quietDueAt(new Date("2027-03-14T05:30:00Z"), "America/New_York", 22, 2);
    expect(due.toISOString()).toBe("2027-03-14T07:00:00.000Z"); // 03:00 EDT, not 01:00 EST
    expect(inQuietHours(localParts(due, "America/New_York").hour, 22, 2)).toBe(false);
  });
});

describe("digest periods", () => {
  it("keys daily digests by local date and weekly by ISO week", () => {
    expect(localDateKey(new Date("2026-12-21T03:30:00Z"), "America/New_York")).toBe("2026-12-20");
    expect(periodKey("daily", new Date("2026-12-21T03:30:00Z"), "Asia/Tokyo")).toBe("2026-12-21");
    expect(isoWeekKey(2026, 12, 21)).toBe("2026-W52");
    expect(isoWeekKey(2026, 1, 1)).toBe("2026-W01");
    expect(isoWeekKey(2027, 1, 1)).toBe("2026-W53");
    expect(isoWeekKey(2024, 12, 30)).toBe("2025-W01");
    expect(periodKey("weekly", new Date("2026-12-21T15:00:00Z"), "America/New_York")).toBe("2026-W52");
  });

  it("is due in the chosen local hour or the one after; weekly only on Mondays", () => {
    // 2026-12-21 (Monday) 13:07 UTC = 08:07 New York.
    const mon8 = new Date("2026-12-21T13:07:00Z");
    expect(digestDue("daily", mon8, "America/New_York", 8)).toBe(true);
    expect(digestDue("daily", mon8, "America/New_York", 7)).toBe(true);
    expect(digestDue("daily", mon8, "America/New_York", 6)).toBe(false);
    expect(digestDue("daily", mon8, "America/New_York", 9)).toBe(false);
    expect(digestDue("weekly", mon8, "America/New_York", 8)).toBe(true);
    const tue8 = new Date("2026-12-22T13:07:00Z");
    expect(digestDue("weekly", tue8, "America/New_York", 8)).toBe(false);
    expect(digestDue("daily", tue8, "America/New_York", 8)).toBe(true);
    // 23 has no "hour after" (that would cross local midnight into another period).
    const late = new Date("2026-12-22T04:07:00Z"); // 23:07 Monday New York
    expect(digestDue("daily", late, "America/New_York", 23)).toBe(true);
    expect(digestDue("daily", new Date("2026-12-22T05:07:00Z"), "America/New_York", 23)).toBe(false);
  });

  it("uses UTC calendar months for the free monthly instant", () => {
    expect(monthKey(new Date("2026-12-31T23:59:00Z"))).toBe("2026-12");
    expect(monthKey(new Date("2027-01-01T00:00:00Z"))).toBe("2027-01");
  });
});
