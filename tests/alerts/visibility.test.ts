import { describe, expect, it } from "vitest";
import { eventStillShown, type EventVisibility } from "@/lib/alerts/visibility";

function row(over: Partial<EventVisibility> = {}): EventVisibility {
  return {
    brandName: "Example Co",
    brandHidden: false,
    creatorId: 20,
    creatorHidden: false,
    sponsorshipId: 30,
    sHidden: false,
    sStatus: "active",
    sSourceOn: true,
    programId: null,
    pHidden: null,
    pReview: null,
    pSourceOn: null,
    ...over,
  };
}

describe("eventStillShown", () => {
  it("keeps an event whose brand, creator, sponsorship and source are all still public", () => {
    expect(eventStillShown(row())).toBe(true);
    // A brand-level event: no creator, no sponsorship.
    expect(eventStillShown(row({ creatorId: null, creatorHidden: null, sponsorshipId: null, sHidden: null, sStatus: null, sSourceOn: null }))).toBe(true);
  });

  it("drops a sponsorship retracted, disputed, gone or hidden after the match", () => {
    expect(eventStillShown(row({ sStatus: "retracted", sHidden: true }))).toBe(false);
    expect(eventStillShown(row({ sStatus: "disputed" }))).toBe(false);
    expect(eventStillShown(row({ sStatus: "source_gone" }))).toBe(false);
    expect(eventStillShown(row({ sHidden: true }))).toBe(false);
  });

  it("drops a creator taken off PatronWire (/remove), even though only the creator is hidden", () => {
    expect(eventStillShown(row({ creatorHidden: true }))).toBe(false);
  });

  it("drops events from a source switched off, and hidden brands", () => {
    expect(eventStillShown(row({ sSourceOn: false }))).toBe(false);
    expect(eventStillShown(row({ brandHidden: true }))).toBe(false);
    expect(eventStillShown(row({ brandName: null }))).toBe(false);
    // A missing source row counts as switched off (fail closed, like the snapshot publisher).
    expect(eventStillShown(row({ sSourceOn: null }))).toBe(false);
  });

  it("drops program events whose program went back to review, was rejected or hidden", () => {
    const program = { creatorId: null, creatorHidden: null, sponsorshipId: null, sHidden: null, sStatus: null, sSourceOn: null, programId: 7, pHidden: false, pReview: "verified", pSourceOn: true };
    expect(eventStillShown(row(program))).toBe(true);
    expect(eventStillShown(row({ ...program, pReview: "auto" }))).toBe(true);
    expect(eventStillShown(row({ ...program, pReview: "pending" }))).toBe(false);
    expect(eventStillShown(row({ ...program, pReview: "rejected" }))).toBe(false);
    expect(eventStillShown(row({ ...program, pHidden: true }))).toBe(false);
    expect(eventStillShown(row({ ...program, pSourceOn: false }))).toBe(false);
    expect(eventStillShown(row({ ...program, pSourceOn: null }))).toBe(false);
  });
});
