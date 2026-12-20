import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scrollBehavior } from "@/components/billing/scroll";
import { firstSighting, purchaseEvents } from "@/components/billing/PurchaseTracked";
import { pricingNext, promoFromSearch } from "@/components/billing/promo";
import { createGate } from "@/components/billing/singleFlight";
import { safeNext, signInHref } from "@/components/auth/signInState";
import { PLAN_CHANGED_EVENT } from "@/components/billing/events";
import { compareRows } from "@/lib/billing/compare";

describe("plan-card scrolling honours reduced motion", () => {
  afterEach(() => vi.unstubAllGlobals());
  const withMotion = (reduce: boolean) => vi.stubGlobal("window", { matchMedia: (q: string) => ({ matches: reduce && q === "(prefers-reduced-motion: reduce)" }) });

  it("jumps when reduced motion is asked for", () => {
    withMotion(true);
    expect(scrollBehavior()).toBe("auto");
  });
  it("scrolls smoothly otherwise", () => {
    withMotion(false);
    expect(scrollBehavior()).toBe("smooth");
  });
  it("jumps where matchMedia is missing", () => {
    vi.stubGlobal("window", {});
    expect(scrollBehavior()).toBe("auto");
  });
});

describe("purchase and unlock events (the names and shape the analytics count as revenue)", () => {
  it("sends purchase with Stripe's amount in integer cents, the currency, the item and the session id, then unlock", () => {
    expect(purchaseEvents("cs_live_1", { amount: 2000, currency: "usd", item: "pro_month" })).toEqual([
      ["purchase", { amount: 2000, currency: "usd", item: "pro_month", id: "cs_live_1" }],
      ["unlock"],
    ]);
  });
  it("a 100%-off checkout is a purchase of 0", () => {
    expect(purchaseEvents("cs_live_2", { amount: 0, currency: "usd", item: "studio_year" })[0]).toEqual(["purchase", { amount: 0, currency: "usd", item: "studio_year", id: "cs_live_2" }]);
  });
  it("lower-cases the currency", () => {
    expect(purchaseEvents("cs_live_3", { amount: 1000, currency: "USD", item: "scout_month" })[0][1]).toMatchObject({ currency: "usd" });
  });
  it("reports no revenue without a usable amount, but still the unlock", () => {
    expect(purchaseEvents("cs_live_4", null)).toEqual([["unlock"]]);
    expect(purchaseEvents("cs_live_4", { amount: 19.99, currency: "usd", item: "pro_month" })).toEqual([["unlock"]]);
    expect(purchaseEvents("cs_live_4", { amount: -5, currency: "usd", item: "pro_month" })).toEqual([["unlock"]]);
  });
  it("uses neither of the retired event names", () => {
    const names = purchaseEvents("cs_live_5", { amount: 2000, currency: "usd", item: "pro_month" }).map(([name]) => name);
    expect(names).toEqual(["purchase", "unlock"]);
    const src = readFileSync(fileURLToPath(new URL("../../src/components/billing/PurchaseTracked.tsx", import.meta.url)), "utf8");
    expect(src).not.toContain("purchase_confirmed");
  });
});

describe("the events fire once per checkout session", () => {
  it("first sighting records the id; the next one does not count", () => {
    const a = firstSighting(null, "cs_1");
    expect(a.first).toBe(true);
    const b = firstSighting(a.next, "cs_1");
    expect(b.first).toBe(false);
    expect(firstSighting(b.next, "cs_2").first).toBe(true);
  });
  it("survives junk in storage and keeps the list short", () => {
    expect(firstSighting("{not json", "cs_1").first).toBe(true);
    let stored: string | null = null;
    for (let i = 0; i < 30; i++) stored = firstSighting(stored, `cs_${i}`).next;
    expect((JSON.parse(stored!) as string[]).length).toBe(20);
  });
});

describe("promotion code in the pricing link (?promo=CODE)", () => {
  it("is read from the address as it is", () => {
    expect(promoFromSearch("?promo=LAUNCH20")).toBe("LAUNCH20");
    expect(promoFromSearch("?plan=pro&interval=year&promo=launch20")).toBe("launch20");
    expect(promoFromSearch(new URLSearchParams("promo=%20Creator-50_x%20"))).toBe("Creator-50_x");
  });
  it("is nothing when absent, empty, or not shaped like a code (it is shown on the page)", () => {
    for (const s of ["", "?plan=pro", "?promo=", "?promo=%20", "?promo=two+words", "?promo=%3Cb%3Ehi%3C%2Fb%3E", "?promo=visit%20evil.example", `?promo=${"A".repeat(65)}`]) {
      expect(promoFromSearch(s), s).toBeNull();
    }
  });
  it("survives the sign-in round trip: the sheet comes back to /pricing with the plan and the code", () => {
    const next = pricingNext({ plan: "pro", interval: "month" }, "LAUNCH20");
    expect(next).toBe("/pricing?plan=pro&interval=month&promo=LAUNCH20");
    expect(safeNext(next)).toBe(next);
    const href = signInHref(next);
    const back = new URLSearchParams(href.slice(1)).get("next");
    expect(back).toBe(next);
    expect(promoFromSearch(new URL(back!, "https://patronwire.com").search)).toBe("LAUNCH20");
  });
  it("adds nothing without a code", () => {
    expect(pricingNext({ plan: "scout", interval: "year" })).toBe("/pricing?plan=scout&interval=year");
    expect(pricingNext({ plan: "scout", interval: "year" }, null)).toBe("/pricing?plan=scout&interval=year");
  });
});

describe("one checkout request at a time", () => {
  it("lets the first tap through and holds the second until the first is done", () => {
    const gate = createGate();
    expect(gate.enter()).toBe(true);
    // The second tap of a double tap, before anything has rendered.
    expect(gate.enter()).toBe(false);
    expect(gate.enter()).toBe(false);
    gate.leave();
    expect(gate.enter()).toBe(true);
  });
  it("each pricing page has its own gate", () => {
    const a = createGate();
    const b = createGate();
    expect(a.enter()).toBe(true);
    expect(b.enter()).toBe(true);
  });
});

describe("cross-page contract", () => {
  it("the dashboard listens for this event name after an in-place plan change", () => {
    expect(PLAN_CHANGED_EVENT).toBe("pw:plan-changed");
  });
  it("the compare table does not promise Free the partnership contacts (Scout and up)", () => {
    const row = compareRows().find((r) => r.key === "profileViewsPerMonth")!;
    expect(row.help).not.toMatch(/^Contact routes/);
    expect(row.help).toMatch(/partnership email on paid plans/);
  });
});
