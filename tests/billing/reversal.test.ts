import { describe, expect, it } from "vitest";
import { chargeOwner, isFullRefund, reversalOf, reverseCharge, type CancelResult, type ChargeLike, type OwnedSubscription, type ReversalDeps } from "@/lib/billing/reversal";

const day = 86_400;
const t0 = 1_800_000_000; // unix seconds
const at = (sec: number) => new Date(sec * 1000);

const charge = (over: Partial<ChargeLike> = {}): ChargeLike => ({
  id: "ch_1",
  amount: 2000,
  amount_refunded: 2000,
  currency: "usd",
  created: t0,
  disputed: false,
  customer: "cus_1",
  payment_intent: "pi_1",
  ...over,
});

const row = (id: string, status: string, periodEndSec: number | null): OwnedSubscription => ({ id, status, currentPeriodEnd: periodEndSec === null ? null : at(periodEndSec) });

interface World {
  users?: Record<string, string>;
  rows?: OwnedSubscription[];
  /** What Stripe says about the charge's invoice (undefined = no permission). */
  onInvoice?: string | null;
  cancel?: Record<string, CancelResult>;
}

function world(w: World = {}) {
  const canceled: string[] = [];
  const notices: { subject: string; text: string }[] = [];
  const logs: { level: string; message: string }[] = [];
  const deps: ReversalDeps = {
    userByCustomer: async (c) => ((w.users ?? { cus_1: "user_1" })[c] ? { id: (w.users ?? { cus_1: "user_1" })[c] } : null),
    subscriptionsOf: async () => w.rows ?? [row("sub_1", "active", t0 + 30 * day)],
    subscriptionOfCharge: async () => ("onInvoice" in w ? w.onInvoice : undefined),
    cancelNow: async (id) => {
      const r = w.cancel?.[id] ?? "canceled";
      if (r === "canceled") canceled.push(id);
      return r;
    },
    notify: async (subject, text) => {
      notices.push({ subject, text });
    },
    log: async (level, message) => {
      logs.push({ level, message });
    },
  };
  return { deps, canceled, notices, logs };
}

describe("refund arithmetic", () => {
  it("a refund is full when everything charged went back", () => {
    expect(isFullRefund({ amount: 2000, amount_refunded: 2000 })).toBe(true);
    expect(isFullRefund({ amount: 2000, amount_refunded: 2500 })).toBe(true);
    expect(isFullRefund({ amount: 2000, amount_refunded: 1999 })).toBe(false);
    expect(isFullRefund({ amount: 2000, amount_refunded: 0 })).toBe(false);
    expect(isFullRefund({ amount: 0, amount_refunded: 0 })).toBe(false);
  });
  it("reconciliation looks for a dispute first, then a refund in full", () => {
    expect(reversalOf({ amount: 2000, amount_refunded: 0, disputed: true })).toBe("dispute");
    expect(reversalOf({ amount: 2000, amount_refunded: 2000, disputed: true })).toBe("dispute");
    expect(reversalOf({ amount: 2000, amount_refunded: 2000, disputed: false })).toBe("refund");
    expect(reversalOf({ amount: 2000, amount_refunded: 500 })).toBeNull();
    expect(reversalOf({ amount: 2000, amount_refunded: 0 })).toBeNull();
  });
});

describe("which subscription a charge paid for, from our own rows", () => {
  it("the only one whose paid period covers the charge", () => {
    expect(chargeOwner(t0, [row("sub_1", "active", t0 + 30 * day)])).toEqual({ kind: "one", row: row("sub_1", "active", t0 + 30 * day) });
    // An earlier subscription that ended before the charge was made cannot be it.
    expect(chargeOwner(t0, [row("sub_old", "canceled", t0 - 90 * day), row("sub_new", "active", t0 + 30 * day)])).toMatchObject({ kind: "one", row: { id: "sub_new" } });
  });
  it("is undecided when two could be it — including one cancelled by hand just before its refund", () => {
    const live = row("sub_keep", "active", t0 + 30 * day);
    const duplicate = row("sub_dup", "canceled", t0 + 30 * day);
    expect(chargeOwner(t0, [live, duplicate])).toEqual({ kind: "several", ids: ["sub_keep", "sub_dup"] });
    expect(chargeOwner(t0, [live, row("sub_other", "active", t0 + 365 * day)])).toMatchObject({ kind: "several" });
  });
  it("none when nothing covers it; an unknown period end still counts", () => {
    expect(chargeOwner(t0, [])).toEqual({ kind: "none" });
    expect(chargeOwner(t0, [row("sub_old", "canceled", t0 - day)])).toEqual({ kind: "none" });
    expect(chargeOwner(t0, [row("sub_x", "active", null)])).toMatchObject({ kind: "one", row: { id: "sub_x" } });
  });
});

describe("a refunded charge", () => {
  it("in full: the subscription on its invoice is cancelled at once and the owner told", async () => {
    const w = world({ onInvoice: "sub_1" });
    expect(await reverseCharge(charge(), "refund", w.deps)).toEqual({ result: "revoked", userId: "user_1", subscriptionId: "sub_1" });
    expect(w.canceled).toEqual(["sub_1"]);
    expect(w.notices).toHaveLength(1);
    expect(w.notices[0].subject).toBe("Refund in full: subscription cancelled");
    expect(w.notices[0].text).toContain("ch_1");
    expect(w.notices[0].text).toContain("20.00 USD");
    expect(w.notices[0].text).toContain("sub_1");
  });

  it("in part: nothing is cancelled, the owner is told the plan is unchanged", async () => {
    const w = world({ onInvoice: "sub_1" });
    expect(await reverseCharge(charge({ amount_refunded: 500 }), "refund", w.deps)).toEqual({ result: "partial", userId: "user_1" });
    expect(w.canceled).toEqual([]);
    expect(w.notices).toHaveLength(1);
    expect(w.notices[0].subject).toBe("Partial refund recorded");
    expect(w.notices[0].text).toContain("5.00 USD");
    expect(w.notices[0].text).toMatch(/plan is unchanged/);
  });

  it("of another app's customer is ignored: nothing cancelled, nobody told", async () => {
    const w = world({ onInvoice: "sub_theirs" });
    expect(await reverseCharge(charge({ customer: "cus_other_app" }), "refund", w.deps)).toEqual({ result: "ignored" });
    expect(await reverseCharge(charge({ customer: null }), "refund", w.deps)).toEqual({ result: "ignored" });
    expect(await reverseCharge(charge({ customer: { id: "cus_other_app" } }), "dispute", w.deps)).toEqual({ result: "ignored" });
    expect(w.canceled).toEqual([]);
    expect(w.notices).toEqual([]);
  });

  it("never ends a subscription that is not PatronWire's, even on one of our customers", async () => {
    const w = world({ onInvoice: "sub_foreign", cancel: { sub_foreign: "foreign" } });
    expect(await reverseCharge(charge(), "refund", w.deps)).toEqual({ result: "ignored" });
    expect(w.canceled).toEqual([]);
    expect(w.notices).toEqual([]);
  });

  it("without invoice access: the person's one subscription covering the charge is the one", async () => {
    const w = world({ rows: [row("sub_old", "canceled", t0 - 60 * day), row("sub_now", "active", t0 + 30 * day)] });
    expect(await reverseCharge(charge(), "refund", w.deps)).toEqual({ result: "revoked", userId: "user_1", subscriptionId: "sub_now" });
    expect(w.canceled).toEqual(["sub_now"]);
  });

  it("without invoice access and two candidates: nothing is cancelled, the owner decides", async () => {
    // A duplicate was cancelled and refunded by hand; the subscription the person keeps must survive.
    const w = world({ rows: [row("sub_keep", "active", t0 + 30 * day), row("sub_dup", "canceled", t0 + 30 * day)] });
    expect(await reverseCharge(charge(), "refund", w.deps)).toEqual({ result: "unmatched", userId: "user_1", candidates: ["sub_keep", "sub_dup"] });
    expect(w.canceled).toEqual([]);
    expect(w.notices).toHaveLength(1);
    expect(w.notices[0].subject).toBe("Refund in full: check the subscription");
    expect(w.notices[0].text).toContain("sub_keep, sub_dup");
  });

  it("that Stripe says paid for no subscription ends none, whatever the person has", async () => {
    const w = world({ onInvoice: null, rows: [row("sub_1", "active", t0 + 30 * day)] });
    expect(await reverseCharge(charge(), "refund", w.deps)).toEqual({ result: "unmatched", userId: "user_1", candidates: [] });
    expect(w.canceled).toEqual([]);
    expect(w.notices).toHaveLength(1);
  });

  it("whose subscription already ended changes nothing (a second delivery, or the owner was faster)", async () => {
    const w = world({ onInvoice: "sub_1", cancel: { sub_1: "ended" } });
    expect(await reverseCharge(charge(), "refund", w.deps)).toEqual({ result: "ended", userId: "user_1", subscriptionId: "sub_1" });
    expect(w.canceled).toEqual([]);
    expect(w.notices[0].subject).toBe("Refund in full recorded");
  });

  it("that the key may not cancel is handed to the owner, not retried forever", async () => {
    const w = world({ onInvoice: "sub_1", cancel: { sub_1: "denied" } });
    expect(await reverseCharge(charge(), "refund", w.deps)).toEqual({ result: "manual", userId: "user_1", subscriptionId: "sub_1" });
    expect(w.notices[0].subject).toBe("Refund in full: cancel the subscription by hand");
  });

  it("lets a Stripe failure through, so the webhook answers 500 and Stripe sends the event again", async () => {
    const w = world({ onInvoice: "sub_1" });
    w.deps.cancelNow = async () => {
      throw new Error("stripe is down");
    };
    await expect(reverseCharge(charge(), "refund", w.deps)).rejects.toThrow("stripe is down");
    expect(w.notices).toEqual([]);
  });
});

describe("a disputed charge", () => {
  it("ends the subscription whatever the amount, and reminds the owner to answer the dispute", async () => {
    const w = world({ onInvoice: "sub_1" });
    expect(await reverseCharge(charge({ amount_refunded: 0, disputed: true }), "dispute", w.deps)).toEqual({ result: "revoked", userId: "user_1", subscriptionId: "sub_1" });
    expect(w.canceled).toEqual(["sub_1"]);
    expect(w.notices[0].subject).toBe("Dispute opened: subscription cancelled");
    expect(w.notices[0].text).toMatch(/Answer the dispute/);
  });
});

describe("reconciliation's use (the subscription is known, and it runs every day)", () => {
  it("ends the subscription it read the charge from, without matching", async () => {
    const w = world({ rows: [row("sub_a", "active", t0 + 30 * day), row("sub_b", "active", t0 + 30 * day)] });
    w.deps.subscriptionOfCharge = async () => {
      throw new Error("must not be asked");
    };
    expect(await reverseCharge(charge(), "refund", w.deps, { subscriptionId: "sub_b", quiet: true })).toEqual({ result: "revoked", userId: "user_1", subscriptionId: "sub_b" });
    expect(w.canceled).toEqual(["sub_b"]);
    // A change is always reported, quiet or not.
    expect(w.notices).toHaveLength(1);
  });

  it("stays silent about what it cannot match or what has already ended", async () => {
    const undecided = world({ rows: [row("sub_keep", "active", t0 + 30 * day), row("sub_dup", "canceled", t0 + 30 * day)] });
    expect((await reverseCharge(charge(), "refund", undecided.deps, { quiet: true })).result).toBe("unmatched");
    expect(undecided.notices).toEqual([]);
    expect(undecided.logs).toEqual([{ level: "info", message: "refund: no single subscription matches the charge" }]);

    const over = world({ cancel: { sub_1: "ended" } });
    expect((await reverseCharge(charge(), "refund", over.deps, { subscriptionId: "sub_1", quiet: true })).result).toBe("ended");
    expect(over.notices).toEqual([]);
  });

  it("still speaks up when it could not cancel", async () => {
    const w = world({ cancel: { sub_1: "denied" } });
    expect((await reverseCharge(charge(), "dispute", w.deps, { subscriptionId: "sub_1", quiet: true })).result).toBe("manual");
    expect(w.notices).toHaveLength(1);
  });
});
