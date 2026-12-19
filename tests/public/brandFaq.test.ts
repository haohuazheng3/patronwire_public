import { describe, expect, it } from "vitest";
import { brandFaq, latestPublicSponsorship } from "@/lib/public/brandFaq";
import { profile, program, row } from "./fixtures";

describe("brandFaq", () => {
  it("asks nothing the data cannot answer", () => {
    const p = profile({}, { sponsorshipsAll: 0, creators90d: 0, lastSeenAt: null });
    expect(brandFaq(p)).toEqual([]);
  });

  it("answers from the record, with real counts", () => {
    const p = profile(
      {
        sponsorships: [row({ observedAt: "2026-12-01T00:00:00Z" })],
        totals: { byPlatform: { podcast: 6, newsletter: 2 }, byBand: { nano: 1, micro: 2, mid: 1 }, byKind: { paid: 8 }, byMonth: [] },
        programs: [program({ title: "Example Affiliates", kind: "affiliate", payModel: "rev_share", commissionPct: 20 })],
      },
      { name: "Acme", sponsorshipsAll: 8, creators90d: 3, partnerUrl: "https://acme.example/partners" },
    );
    const faq = brandFaq(p);
    const qs = faq.map((x) => x.q);
    expect(qs).toContain("Does Acme sponsor creators?");
    expect(qs).toContain("Where does Acme sponsor creators?");
    expect(qs).toContain("Does Acme sponsor small creators?");
    expect(qs).toContain("Does Acme have a creator or affiliate program?");
    expect(qs).toContain("How do I pitch Acme for a sponsorship?");
    const yes = faq.find((x) => x.q === "Does Acme sponsor creators?")!;
    expect(yes.a).toContain("8 sponsorships");
    expect(yes.a).toContain("Dec 1, 2026");
    const small = faq.find((x) => x.q === "Does Acme sponsor small creators?")!;
    expect(small.a).toContain("3 of the 4");
    const prog = faq.find((x) => x.q.includes("program"))!;
    expect(prog.a).toContain("20% commission");
  });

  it("never dates a sponsorship from lastSeenAt when no row is public yet", () => {
    // A brand with a program page whose only sponsorships are still inside the 7-day delay.
    const p = profile({ sponsorships: [], programs: [program()] }, { name: "Fresh", sponsorshipsAll: 2, lastSeenAt: "2026-12-16T00:00:00.000Z" });
    const a = brandFaq(p).find((x) => x.q === "Does Fresh sponsor creators?")!.a;
    expect(a).not.toContain("Dec 16");
    expect(a).not.toContain("most recent");
    expect(a).toContain("None is public yet");
  });

  it("says so when no small creators were paid", () => {
    const p = profile({ totals: { byPlatform: {}, byBand: { macro: 2 }, byKind: {}, byMonth: [] } }, { name: "Big", sponsorshipsAll: 2 });
    expect(brandFaq(p).find((x) => x.q.includes("small"))?.a).toMatch(/^Not so far/);
  });

  it("dates the newest public sponsorship from the rows only, whatever their order", () => {
    const p = profile({ sponsorships: [row({ observedAt: "2026-11-02T00:00:00Z" }), row({ observedAt: "2026-12-03T00:00:00Z" }), row({ observedAt: "2026-10-01T00:00:00Z" })] }, { lastSeenAt: "2026-12-18T00:00:00Z" });
    expect(latestPublicSponsorship(p)).toBe("2026-12-03T00:00:00Z");
    expect(latestPublicSponsorship(profile({ sponsorships: [] }, { lastSeenAt: "2026-12-18T00:00:00Z" }))).toBeNull();
  });
});
