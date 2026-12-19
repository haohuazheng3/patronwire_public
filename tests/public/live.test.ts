import { describe, expect, it } from "vitest";
import { decodeCursor, encodeCursor, monthWindow, profileViewKey } from "@/lib/public/live";

describe("live helpers", () => {
  it("round-trips feed cursors", () => {
    const c = encodeCursor({ observedAt: "2026-12-18T10:20:30.000Z", id: 42 });
    expect(decodeCursor(c)).toEqual({ at: new Date("2026-12-18T10:20:30.000Z"), id: 42 });
  });

  it("rejects malformed cursors", () => {
    expect(decodeCursor(null)).toBeNull();
    expect(decodeCursor("not-base64-$$$")).toBeNull();
    expect(decodeCursor(Buffer.from("2026-12-18_42").toString("base64url"))).toBeNull();
    expect(decodeCursor(Buffer.from("2026-12-18T10:20:30.000Z_1e9").toString("base64url"))).toBeNull();
  });

  it("windows profile views by UTC month", () => {
    const w = monthWindow(new Date("2026-12-31T23:59:00Z"));
    expect(w.month).toBe("2026-12");
    expect(w.resetAt.toISOString()).toBe("2027-01-01T00:00:00.000Z");
    expect(profileViewKey("u1", 7, "2026-12")).toBe("pv:u1:7:2026-12");
  });
});
