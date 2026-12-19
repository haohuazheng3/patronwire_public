import { describe, expect, it } from "vitest";
import { adjacentWeeks, isoWeekOf, parseWeek, sortWeeksDesc, weekKey, weekRangeLabel, weekStart, weeksInYear, weekTitle } from "@/lib/public/week";

describe("ISO weeks", () => {
  it("parses and formats keys", () => {
    expect(parseWeek("2026-w51")).toEqual({ year: 2026, week: 51 });
    expect(parseWeek("2026-w00")).toBeNull();
    expect(parseWeek("2026-w54")).toBeNull();
    expect(parseWeek("2026-W51")).toBeNull();
    expect(weekKey({ year: 2026, week: 3 })).toBe("2026-w03");
  });

  it("knows which years have 53 weeks", () => {
    expect(weeksInYear(2026)).toBe(53);
    expect(weeksInYear(2025)).toBe(52);
    expect(weeksInYear(2020)).toBe(53);
    expect(parseWeek("2026-w53")).toEqual({ year: 2026, week: 53 });
    expect(parseWeek("2025-w53")).toBeNull();
  });

  it("finds the ISO week of a date, across year boundaries", () => {
    expect(isoWeekOf(new Date("2026-12-19T12:00:00Z"))).toEqual({ year: 2026, week: 51 });
    expect(isoWeekOf(new Date("2027-01-01T12:00:00Z"))).toEqual({ year: 2026, week: 53 });
    expect(isoWeekOf(new Date("2024-12-30T12:00:00Z"))).toEqual({ year: 2025, week: 1 });
  });

  it("starts weeks on Monday", () => {
    expect(weekStart({ year: 2026, week: 51 }).toISOString()).toBe("2026-12-14T00:00:00.000Z");
    expect(weekStart({ year: 2025, week: 1 }).toISOString()).toBe("2024-12-30T00:00:00.000Z");
  });

  it("labels weeks", () => {
    expect(weekRangeLabel("2026-w51")).toBe("Dec 14 – Dec 20, 2026");
    expect(weekRangeLabel("2025-w01")).toBe("Dec 30, 2024 – Jan 5, 2025");
    expect(weekTitle("2026-w51")).toBe("Week 51, 2026");
    expect(weekRangeLabel("junk")).toBe("junk");
  });

  it("sorts and navigates the archive", () => {
    const weeks = ["2026-w49", "2026-w51", "bad", "2026-w50", "2026-w51"];
    expect(sortWeeksDesc(weeks)).toEqual(["2026-w51", "2026-w50", "2026-w49"]);
    expect(adjacentWeeks("2026-w50", weeks)).toEqual({ prev: "2026-w49", next: "2026-w51" });
    expect(adjacentWeeks("2026-w51", weeks)).toEqual({ prev: "2026-w50", next: null });
    expect(adjacentWeeks("2026-w01", weeks)).toEqual({ prev: null, next: null });
  });
});
