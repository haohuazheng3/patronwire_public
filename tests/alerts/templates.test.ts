import { describe, expect, it } from "vitest";
import type { EventView } from "@/lib/alerts/types";
import { ALERT_MAX_ITEMS, alertEmail } from "@/lib/mail/templates/alert";
import { FREE_FULL_ITEMS, digestEmail } from "@/lib/mail/templates/digest";
import type { MailItem } from "@/lib/mail/templates/item";
import { trialEndingEmail } from "@/lib/mail/templates/trialEnding";

const SITE = "https://patronwire.com";
const UNSUB = `${SITE}/api/me/unsubscribe?token=abc.def`;
const HEADERS = { "List-Unsubscribe": `<${UNSUB}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" };

// Synthetic placeholder event (example.com is reserved for documentation): no real brand or creator data.
function event(i: number, over: Partial<EventView> = {}): EventView {
  return {
    id: i,
    kind: "small_creator",
    kindName: "Pays creators under 100k",
    title: `Example Co <b>sponsors</b> show ${i}`,
    occurredAt: "2026-12-19T10:00:00.000Z",
    confidence: 90,
    inferred: false,
    platform: "podcast",
    audienceBand: "nano",
    categories: ["ai-tools"],
    payoutUsd: null,
    payModel: null,
    brand: { id: 1, slug: "example-co", name: "Example Co", domain: "example.com" },
    creator: { id: 2, slug: "example-show", title: "Example Show", platform: "podcast", audienceBand: "nano" },
    evidence: "This episode is brought to you by Example Co.",
    evidenceUrl: "https://example.com/episodes/1",
    program: null,
    ...over,
  };
}
const item = (i: number, over: Partial<EventView> = {}): MailItem => ({ matchId: 100 + i, reason: "Matches your rule “Small pods”", event: event(i, over) });

describe("alert email", () => {
  it("escapes event text, links the match and carries one-click unsubscribe headers", () => {
    const m = alertEmail({ to: "a@example.com", items: [item(1)], site: SITE, manageUrl: `${SITE}/dashboard?tab=settings`, unsubscribeUrl: UNSUB, unsubscribeHeaders: HEADERS, suggestPush: true, ref: "r1" });
    expect(m.kind).toBe("alert");
    expect(m.html).not.toContain("<b>sponsors</b>");
    expect(m.html).toContain("&lt;b&gt;sponsors&lt;/b&gt;");
    expect(m.html).toContain("m=101");
    expect(m.html).toContain(UNSUB.replace(/&/g, "&amp;"));
    expect(m.text).toContain(UNSUB);
    expect(m.text).toContain(`${SITE}/install`);
    expect(m.headers).toMatchObject({ ...HEADERS, "X-Entity-Ref-ID": "r1" });
  });

  it("coalesces several matches into one email", () => {
    const m = alertEmail({ to: "a@example.com", items: [item(1), item(2), item(3), item(4)], site: SITE, manageUrl: SITE, unsubscribeUrl: null, unsubscribeHeaders: {}, suggestPush: false, ref: "r2" });
    expect(m.kind).toBe("alert_batch");
    expect(m.subject.startsWith("4 new matches")).toBe(true);
    expect(m.text).not.toContain("/install");
  });

  it("lists at most ALERT_MAX_ITEMS matches in full and counts the rest, so Gmail never clips the footer", () => {
    const items = Array.from({ length: 40 }, (_, i) => item(i + 1));
    const m = alertEmail({ to: "a@example.com", items, site: SITE, manageUrl: SITE, unsubscribeUrl: UNSUB, unsubscribeHeaders: HEADERS, suggestPush: false, ref: "r4" });
    expect(m.subject.startsWith("40 new matches")).toBe(true);
    expect(m.html).toContain(`m=${100 + ALERT_MAX_ITEMS}`);
    expect(m.html).not.toContain(`m=${100 + ALERT_MAX_ITEMS + 1}`);
    expect(m.html).toContain(`+${40 - ALERT_MAX_ITEMS} more`);
    expect(m.text).toContain(`+${40 - ALERT_MAX_ITEMS} more in your inbox`);
    expect(m.html?.length ?? 0).toBeLessThan(60_000);
    expect(m.html).toContain(UNSUB.replace(/&/g, "&amp;"));
  });

  it("labels inferred sponsorships as inferred", () => {
    const m = alertEmail({ to: "a@example.com", items: [item(1, { inferred: true, confidence: 60 })], site: SITE, manageUrl: SITE, unsubscribeUrl: UNSUB, unsubscribeHeaders: HEADERS, suggestPush: false, ref: "r3" });
    expect(m.html).toContain("Inferred");
  });
});

describe("digest email", () => {
  const items = Array.from({ length: 7 }, (_, i) => item(i + 1));
  it("shows Free members three in full and an honest count of the rest", () => {
    const m = digestEmail({ to: "a@example.com", cadence: "weekly", items, free: true, feedDelayDays: 7, site: SITE, manageUrl: SITE, unsubscribeUrl: UNSUB, unsubscribeHeaders: HEADERS, ref: "d1" });
    expect(m.kind).toBe("digest_weekly");
    expect(m.subject).toBe("Your weekly PatronWire digest: 7 new matches");
    const shownCount = (m.text.match(/m=\d+/g) ?? []).length;
    expect(shownCount).toBe(FREE_FULL_ITEMS);
    expect(m.text).toContain(`+${7 - FREE_FULL_ITEMS} more matches — upgrade to see them now`);
    expect(m.text).toContain("unlocks in your inbox 7 days after we find it");
    expect(m.headers?.["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
  });

  it("shows paid members everything", () => {
    const m = digestEmail({ to: "a@example.com", cadence: "daily", items, free: false, feedDelayDays: 0, site: SITE, manageUrl: SITE, unsubscribeUrl: UNSUB, unsubscribeHeaders: HEADERS, ref: "d2" });
    expect((m.text.match(/m=\d+/g) ?? []).length).toBe(7);
    expect(m.text).not.toContain("upgrade");
  });
});

describe("trial ending email", () => {
  it("states the end date and what Free keeps", () => {
    const m = trialEndingEmail({ to: "a@example.com", endsAt: new Date("2026-12-20T12:00:00Z"), isTrial: true, site: SITE, manageUrl: `${SITE}/dashboard?tab=plan`, unsubscribeUrl: UNSUB, unsubscribeHeaders: HEADERS });
    expect(m.subject.length).toBeGreaterThan(5);
    expect(m.text).toContain("Free");
    expect(m.text).toContain(`${SITE}/pricing`);
  });
});
