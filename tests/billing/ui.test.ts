import { afterEach, describe, expect, it, vi } from "vitest";
import { scrollBehavior } from "@/components/billing/scroll";
import { firstSighting } from "@/components/billing/PurchaseTracked";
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

describe("purchase_confirmed fires once per checkout session", () => {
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
