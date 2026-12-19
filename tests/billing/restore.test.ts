import { describe, expect, it } from "vitest";
import type { PriceLookup } from "@/lib/billing/core";
import { NO_RESTORE, missedRestore, restoreMemory, restoreUpdate, type RestoreSource } from "@/lib/billing/restore";

const lookup: PriceLookup = (plan, interval) => `price_${plan}_${interval}`;
const end = 1_800_000_000;
const now = end - 10 * 86_400;

/** A subscription as it is after upgradeNow prepared it (back on the Pro price) and the upgrade did not happen. */
const prepared = (meta: Record<string, string>, over: Partial<RestoreSource> = {}): RestoreSource => ({
  metadata: { app: "patronwire", userId: "user_1", plan: "pro", interval: "month", ...meta },
  cancel_at: null,
  cancel_at_period_end: false,
  pending_update: null,
  items: { data: [{ id: "si_1", current_period_end: end, price: { id: "price_pro_month", recurring: { interval: "month" } } }] },
  ...over,
});

describe("restore memory (what an upgrade undid beforehand)", () => {
  it("remembers a waiting downgrade with its period, and a portal cancellation", () => {
    expect(restoreMemory({ waiting: "scout", periodEnd: end, cancelAt: end })).toEqual({ restore_plan: "scout", restore_until: String(end), restore_cancel_at: String(end) });
  });
  it("clears every key it does not set", () => {
    expect(restoreMemory({ waiting: null, periodEnd: end, cancelAt: null })).toEqual(NO_RESTORE);
  });
});

describe("restoreUpdate (an unpaid upgrade lapsed or failed)", () => {
  it("puts the waiting downgrade back, nothing charged", () => {
    const u = restoreUpdate(prepared(restoreMemory({ waiting: "scout", periodEnd: end, cancelAt: null })), now, lookup);
    expect(u).toEqual({
      items: [{ id: "si_1", price: "price_scout_month" }],
      proration_behavior: "none",
      metadata: { ...NO_RESTORE, plan: "scout", interval: "month", paid_plan: "pro", paid_until: String(end) },
    });
  });

  it("puts a portal cancellation back while its time is still ahead", () => {
    const u = restoreUpdate(prepared(restoreMemory({ waiting: null, periodEnd: end, cancelAt: end })), now, lookup);
    expect(u).toEqual({ cancel_at: end, metadata: { ...NO_RESTORE } });
    // Past its time: only the memory is cleared.
    expect(restoreUpdate(prepared(restoreMemory({ waiting: null, periodEnd: end, cancelAt: now - 1 })), now, lookup)).toEqual({ metadata: { ...NO_RESTORE } });
  });

  it("does nothing while the upgrade still waits for the bank", () => {
    expect(restoreUpdate(prepared(restoreMemory({ waiting: "scout", periodEnd: end, cancelAt: end }), { pending_update: { expires_at: now + 3600 } }), now, lookup)).toBeNull();
  });

  it("does nothing without memory (the upgrade went through and cleared it)", () => {
    expect(restoreUpdate(prepared({ ...NO_RESTORE }), now, lookup)).toBeNull();
    expect(restoreUpdate(prepared({}), now, lookup)).toBeNull();
  });

  it("does not bring a downgrade back into a later period, or over a higher plan", () => {
    const rolled = prepared(restoreMemory({ waiting: "scout", periodEnd: end - 30 * 86_400, cancelAt: null }));
    expect(restoreUpdate(rolled, now, lookup)).toEqual({ metadata: { ...NO_RESTORE } });
    const higher = prepared(restoreMemory({ waiting: "studio", periodEnd: end, cancelAt: null }));
    expect(restoreUpdate(higher, now, lookup)).toEqual({ metadata: { ...NO_RESTORE } });
  });

  it("does not set a cancellation over one the person set since", () => {
    const u = restoreUpdate(prepared(restoreMemory({ waiting: null, periodEnd: end, cancelAt: end }), { cancel_at_period_end: true }), now, lookup);
    expect(u).toEqual({ metadata: { ...NO_RESTORE } });
  });
});

describe("missedRestore (the renewal came before the unpaid upgrade lapsed)", () => {
  const next = end + 30 * 86_400;
  /** Renewed: a new period on the paid plan's price that the upgrade's preparation left in place. */
  const renewed = (meta: Record<string, string>, over: Partial<RestoreSource> = {}): RestoreSource =>
    prepared(meta, { items: { data: [{ id: "si_1", current_period_end: next, price: { id: "price_pro_month", recurring: { interval: "month" } } }] }, ...over });

  it("reports a waiting downgrade the renewal skipped (charged the higher plan); restoreUpdate only clears the memory", () => {
    const sub = renewed(restoreMemory({ waiting: "scout", periodEnd: end, cancelAt: null }));
    expect(missedRestore(sub, end + 60, lookup)).toEqual({ downgrade: "scout", cancelAt: null });
    expect(restoreUpdate(sub, end + 60, lookup)).toEqual({ metadata: { ...NO_RESTORE } });
  });

  it("reports a portal cancellation whose time passed while it was set aside", () => {
    const sub = renewed(restoreMemory({ waiting: null, periodEnd: end, cancelAt: end }));
    expect(missedRestore(sub, end + 60, lookup)).toEqual({ downgrade: null, cancelAt: end });
  });

  it("reports nothing when the restore is still in time, the upgrade still waits, or there is no memory", () => {
    expect(missedRestore(prepared(restoreMemory({ waiting: "scout", periodEnd: end, cancelAt: end })), now, lookup)).toBeNull();
    expect(missedRestore(renewed(restoreMemory({ waiting: "scout", periodEnd: end, cancelAt: end }), { pending_update: { expires_at: next } }), end + 60, lookup)).toBeNull();
    expect(missedRestore(renewed({ ...NO_RESTORE }), end + 60, lookup)).toBeNull();
  });

  it("reports nothing the person has set again since (a cancellation of their own, a lower price)", () => {
    expect(missedRestore(renewed(restoreMemory({ waiting: null, periodEnd: end, cancelAt: end }), { cancel_at_period_end: true }), end + 60, lookup)).toBeNull();
    const lower = renewed(restoreMemory({ waiting: "scout", periodEnd: end, cancelAt: null }), {
      items: { data: [{ id: "si_1", current_period_end: next, price: { id: "price_scout_month", recurring: { interval: "month" } } }] },
    });
    expect(missedRestore(lower, end + 60, lookup)).toBeNull();
  });
});
