import { describe, expect, it } from "vitest";
import { mirrorDiffers, reconcileBilling, type Fetched, type LastCharge, type MirrorRow, type ReconcileCursor, type ReconcileDeps } from "@/lib/billing/reconcile";
import type { PriceLookup, SubscriptionLike } from "@/lib/billing/core";
import type { ChargeLike, ReversalOptions, ReversalOutcome } from "@/lib/billing/reversal";

const lookup: PriceLookup = (plan, interval) => `price_${plan}_${interval}`;
const t0 = 1_800_000_000; // unix seconds
const day = 86_400;

/** A PatronWire subscription as Stripe returns it. */
function stripeSub(id: string, over: { status?: string; userId?: string; plan?: string; periodEnd?: number; app?: string; customer?: string; cancelAtPeriodEnd?: boolean } = {}): SubscriptionLike {
  const plan = over.plan ?? "pro";
  return {
    id,
    status: over.status ?? "active",
    metadata: { app: over.app ?? "patronwire", userId: over.userId ?? "user_1", plan, interval: "month" },
    customer: over.customer ?? "cus_1",
    cancel_at_period_end: over.cancelAtPeriodEnd ?? false,
    cancel_at: null,
    items: { data: [{ current_period_end: over.periodEnd ?? t0 + 30 * day, price: { id: `price_${plan}_month`, recurring: { interval: "month" } } }] },
  };
}

/** The mirror's row for a subscription, in step with stripeSub() unless overridden. */
function mirrorRow(id: string, over: Partial<MirrorRow> = {}): MirrorRow {
  return {
    id,
    userId: "user_1",
    plan: "pro",
    interval: "month",
    status: "active",
    priceId: "price_pro_month",
    currentPeriodEnd: new Date((t0 + 30 * day) * 1000),
    cancelAtPeriodEnd: false,
    nextPlan: null,
    ...over,
  };
}

const refunded = (id = "ch_1"): ChargeLike => ({ id, amount: 2000, amount_refunded: 2000, created: t0, customer: "cus_1", payment_intent: "pi_1" });
const paid = (id = "ch_ok"): ChargeLike => ({ id, amount: 2000, amount_refunded: 0, created: t0, customer: "cus_1", payment_intent: "pi_1" });

interface World {
  rows?: MirrorRow[];
  stripe?: Record<string, SubscriptionLike | "denied" | "missing" | Error>;
  customers?: { userId: string; customerId: string; known: string[] }[];
  lists?: Record<string, SubscriptionLike[] | "denied" | "missing" | Error>;
  charges?: Record<string, LastCharge | null | undefined | Error>;
  reverse?: (charge: ChargeLike, opts: ReversalOptions) => ReversalOutcome;
  cursor?: ReconcileCursor | null;
  /** The clock moves this many ms every time it is read. */
  tick?: number;
}

function world(w: World = {}) {
  const terminal = new Set(["canceled", "incomplete_expired"]);
  const rows = [...(w.rows ?? [])].sort((a, b) => (a.id < b.id ? -1 : 1));
  const customers = [...(w.customers ?? [])].sort((a, b) => (a.userId < b.userId ? -1 : 1));
  const synced: string[] = [];
  const reversed: { chargeId: string; kind: string; opts: ReversalOptions }[] = [];
  const fetchedIds: string[] = [];
  const listed: string[] = [];
  const failures: string[] = [];
  const logs: { level: string; message: string; data: Record<string, unknown> }[] = [];
  const state = { cursor: w.cursor ?? null, saved: [] as (ReconcileCursor | null)[], clock: 0 };
  /** What the fake Stripe answers: the object, a refusal, or a thrown failure. Unknown ids are "missing". */
  function answer<T extends object>(v: T | "denied" | "missing" | Error | undefined): Fetched<T> {
    if (v instanceof Error) throw v;
    if (v === undefined || v === "missing") return { ok: false, why: "missing" };
    if (v === "denied") return { ok: false, why: "denied" };
    return { ok: true, value: v };
  }
  const deps: ReconcileDeps = {
    configured: () => true,
    now: () => (state.clock += w.tick ?? 0),
    loadCursor: async () => state.cursor,
    saveCursor: async (c) => {
      state.cursor = c;
      state.saved.push(c);
    },
    openRows: async (after, limit) => rows.filter((r) => !terminal.has(r.status) && r.id > after).slice(0, limit),
    customers: async (after, limit) => customers.filter((c) => c.userId > after).slice(0, limit),
    fetchSubscription: async (id) => {
      fetchedIds.push(id);
      return answer<SubscriptionLike>(w.stripe?.[id]);
    },
    listSubscriptions: async (customerId) => {
      listed.push(customerId);
      return answer<SubscriptionLike[]>(w.lists?.[customerId] ?? []);
    },
    sync: async (sub) => {
      synced.push(sub.id);
      // What the real sync does to the mirror, as far as later reads here care: the row takes Stripe's status.
      const row = rows.find((r) => r.id === sub.id);
      if (row) row.status = sub.status;
      return { ok: true };
    },
    lastCharge: async (sub) => {
      const c = w.charges?.[sub.id];
      if (c instanceof Error) throw c;
      return c === undefined && !(w.charges && sub.id in w.charges) ? null : c;
    },
    reverse: async (charge, kind, opts) => {
      reversed.push({ chargeId: charge.id, kind, opts });
      return w.reverse ? w.reverse(charge, opts) : { result: "revoked", userId: "user_1", subscriptionId: opts.subscriptionId ?? "sub_matched" };
    },
    log: async (level, message, data) => {
      logs.push({ level, message, data });
    },
    fail: async (message) => {
      failures.push(message);
    },
    lookup,
  };
  return { deps, rows, synced, reversed, fetchedIds, listed, failures, logs, state };
}

const far = Number.MAX_SAFE_INTEGER;

describe("mirrorDiffers", () => {
  const fresh = { id: "sub_1", userId: "user_1", plan: "pro" as const, interval: "month" as const, status: "active", priceId: "price_pro_month", currentPeriodEnd: new Date((t0 + 30 * day) * 1000), cancelAtPeriodEnd: false, nextPlan: null };
  it("is false for a row in step with Stripe", () => {
    expect(mirrorDiffers(mirrorRow("sub_1"), fresh)).toBe(false);
  });
  it("notices a status, period, plan, price or scheduled-end change", () => {
    expect(mirrorDiffers(mirrorRow("sub_1"), { ...fresh, status: "canceled" })).toBe(true);
    expect(mirrorDiffers(mirrorRow("sub_1"), { ...fresh, status: "past_due" })).toBe(true);
    expect(mirrorDiffers(mirrorRow("sub_1"), { ...fresh, currentPeriodEnd: new Date((t0 + 60 * day) * 1000) })).toBe(true);
    expect(mirrorDiffers(mirrorRow("sub_1"), { ...fresh, plan: "studio", priceId: "price_studio_month" })).toBe(true);
    expect(mirrorDiffers(mirrorRow("sub_1"), { ...fresh, cancelAtPeriodEnd: true })).toBe(true);
    expect(mirrorDiffers(mirrorRow("sub_1"), { ...fresh, nextPlan: "scout" })).toBe(true);
  });
  it("does not count what a sync would leave alone (a live row never falls back to incomplete)", () => {
    expect(mirrorDiffers(mirrorRow("sub_1"), { ...fresh, status: "incomplete" })).toBe(false);
  });
});

describe("reconcileBilling: the mirror against Stripe", () => {
  it("leaves rows in step alone and reports a clean run", async () => {
    const w = world({ rows: [mirrorRow("sub_1"), mirrorRow("sub_2")], stripe: { sub_1: stripeSub("sub_1"), sub_2: stripeSub("sub_2") } });
    expect(await reconcileBilling({ deadline: far }, w.deps)).toEqual({ checked: 2, repaired: 0, revoked: 0, errors: 0, done: true });
    expect(w.synced).toEqual([]);
    expect(w.reversed).toEqual([]);
  });

  it("repairs a row whose cancellation never arrived (the webhook was lost)", async () => {
    const w = world({ rows: [mirrorRow("sub_1")], stripe: { sub_1: stripeSub("sub_1", { status: "canceled" }) } });
    const r = await reconcileBilling({ deadline: far }, w.deps);
    expect(r).toEqual({ checked: 1, repaired: 1, revoked: 0, errors: 0, done: true });
    expect(w.synced).toEqual(["sub_1"]);
    // Ended on Stripe: there is no last payment to look at.
    expect(w.reversed).toEqual([]);
  });

  it("repairs a row whose renewal never arrived", async () => {
    const w = world({ rows: [mirrorRow("sub_1", { currentPeriodEnd: new Date((t0 - 5 * day) * 1000) })], stripe: { sub_1: stripeSub("sub_1", { periodEnd: t0 + 25 * day }) } });
    expect(await reconcileBilling({ deadline: far }, w.deps)).toMatchObject({ checked: 1, repaired: 1, errors: 0 });
    expect(w.synced).toEqual(["sub_1"]);
  });

  it("does not read terminal rows again", async () => {
    const w = world({ rows: [mirrorRow("sub_done", { status: "canceled" }), mirrorRow("sub_gone", { status: "incomplete_expired" })], stripe: {} });
    expect(await reconcileBilling({ deadline: far }, w.deps)).toEqual({ checked: 0, repaired: 0, revoked: 0, errors: 0, done: true });
    expect(w.fetchedIds).toEqual([]);
  });

  it("ends a live subscription whose last payment was refunded in full, on the invoice's word", async () => {
    const w = world({ rows: [mirrorRow("sub_1")], stripe: { sub_1: stripeSub("sub_1") }, charges: { sub_1: { charge: refunded(), exact: true } } });
    expect(await reconcileBilling({ deadline: far }, w.deps)).toEqual({ checked: 1, repaired: 0, revoked: 1, errors: 0, done: true });
    expect(w.reversed).toEqual([{ chargeId: "ch_1", kind: "refund", opts: { quiet: true, subscriptionId: "sub_1" } }]);
  });

  it("ends a live subscription whose last payment is disputed", async () => {
    const disputed: ChargeLike = { ...paid("ch_d"), disputed: true };
    const w = world({ rows: [mirrorRow("sub_1")], stripe: { sub_1: stripeSub("sub_1") }, charges: { sub_1: { charge: disputed, exact: true } } });
    expect(await reconcileBilling({ deadline: far }, w.deps)).toMatchObject({ revoked: 1, errors: 0 });
    expect(w.reversed[0]).toMatchObject({ chargeId: "ch_d", kind: "dispute" });
  });

  it("leaves a paid or partly refunded last payment alone", async () => {
    const partly: ChargeLike = { ...paid("ch_p"), amount_refunded: 500 };
    const w = world({
      rows: [mirrorRow("sub_1"), mirrorRow("sub_2"), mirrorRow("sub_3")],
      stripe: { sub_1: stripeSub("sub_1"), sub_2: stripeSub("sub_2"), sub_3: stripeSub("sub_3") },
      charges: { sub_1: { charge: paid(), exact: true }, sub_2: { charge: partly, exact: true }, sub_3: null },
    });
    expect(await reconcileBilling({ deadline: far }, w.deps)).toEqual({ checked: 3, repaired: 0, revoked: 0, errors: 0, done: true });
    expect(w.reversed).toEqual([]);
  });

  it("without invoice access the charge is matched from our rows, never assumed to be this subscription's", async () => {
    const w = world({
      rows: [mirrorRow("sub_1")],
      stripe: { sub_1: stripeSub("sub_1") },
      charges: { sub_1: { charge: refunded(), exact: false } },
      reverse: () => ({ result: "unmatched", userId: "user_1", candidates: ["sub_1", "sub_dup"] }),
    });
    expect(await reconcileBilling({ deadline: far }, w.deps)).toEqual({ checked: 1, repaired: 0, revoked: 0, errors: 0, done: true });
    expect(w.reversed).toEqual([{ chargeId: "ch_1", kind: "refund", opts: { quiet: true } }]);
  });

  it("when Stripe will not say what paid for a subscription, nothing is revoked", async () => {
    const w = world({ rows: [mirrorRow("sub_1")], stripe: { sub_1: stripeSub("sub_1") }, charges: { sub_1: undefined } });
    expect(await reconcileBilling({ deadline: far }, w.deps)).toEqual({ checked: 1, repaired: 0, revoked: 0, errors: 0, done: true });
    expect(w.reversed).toEqual([]);
  });

  it("does not look at the last payment of a subscription that grants nothing", async () => {
    const w = world({
      rows: [mirrorRow("sub_1", { status: "incomplete" })],
      stripe: { sub_1: stripeSub("sub_1", { status: "incomplete" }) },
      charges: { sub_1: { charge: refunded(), exact: true } },
    });
    expect(await reconcileBilling({ deadline: far }, w.deps)).toMatchObject({ checked: 1, revoked: 0 });
    expect(w.reversed).toEqual([]);
  });

  it("counts a refunded subscription it could not cancel as an error", async () => {
    const w = world({
      rows: [mirrorRow("sub_1")],
      stripe: { sub_1: stripeSub("sub_1") },
      charges: { sub_1: { charge: refunded(), exact: true } },
      reverse: () => ({ result: "manual", userId: "user_1", subscriptionId: "sub_1" }),
    });
    expect(await reconcileBilling({ deadline: far }, w.deps)).toMatchObject({ revoked: 0, errors: 1 });
    expect(w.failures[0]).toMatch(/could not be cancelled/);
  });

  it("one failing subscription is counted and the rest still run", async () => {
    const w = world({
      rows: [mirrorRow("sub_1"), mirrorRow("sub_2"), mirrorRow("sub_3")],
      stripe: { sub_1: stripeSub("sub_1"), sub_2: new Error("stripe timed out"), sub_3: stripeSub("sub_3", { status: "canceled" }) },
    });
    const r = await reconcileBilling({ deadline: far }, w.deps);
    expect(r).toEqual({ checked: 2, repaired: 1, revoked: 0, errors: 1, done: true });
    expect(w.fetchedIds).toEqual(["sub_1", "sub_2", "sub_3"]);
    expect(w.failures[0]).toMatch(/sub_2: stripe timed out/);
  });

  it("a subscription Stripe does not know is reported, never switched off", async () => {
    const w = world({ rows: [mirrorRow("sub_ghost")], stripe: { sub_ghost: "missing" } });
    expect(await reconcileBilling({ deadline: far }, w.deps)).toEqual({ checked: 0, repaired: 0, revoked: 0, errors: 1, done: true });
    expect(w.synced).toEqual([]);
    expect(w.rows[0].status).toBe("active");
    expect(w.failures[0]).toMatch(/Stripe does not know it/);
  });

  it("stops asking once the key turns out not to read subscriptions", async () => {
    const w = world({ rows: [mirrorRow("sub_1"), mirrorRow("sub_2"), mirrorRow("sub_3")], stripe: { sub_1: "denied", sub_2: stripeSub("sub_2"), sub_3: stripeSub("sub_3") } });
    const r = await reconcileBilling({ deadline: far }, w.deps);
    expect(r).toMatchObject({ checked: 0, errors: 1 });
    expect(w.fetchedIds).toEqual(["sub_1"]);
  });
});

describe("reconcileBilling: paid on Stripe, missing from the mirror", () => {
  it("adds a live PatronWire subscription the mirror never saw", async () => {
    const w = world({
      customers: [{ userId: "user_1", customerId: "cus_1", known: [] }],
      lists: { cus_1: [stripeSub("sub_lost")] },
    });
    expect(await reconcileBilling({ deadline: far }, w.deps)).toEqual({ checked: 1, repaired: 1, revoked: 0, errors: 0, done: true });
    expect(w.synced).toEqual(["sub_lost"]);
  });

  it("ignores other apps' subscriptions on the shared account, known ones, and ones that grant nothing", async () => {
    const w = world({
      customers: [{ userId: "user_1", customerId: "cus_1", known: ["sub_known"] }],
      lists: {
        cus_1: [stripeSub("sub_other_app", { app: "otherapp" }), stripeSub("sub_known"), stripeSub("sub_unpaid", { status: "incomplete" }), stripeSub("sub_over", { status: "canceled" })],
      },
    });
    expect(await reconcileBilling({ deadline: far }, w.deps)).toEqual({ checked: 0, repaired: 0, revoked: 0, errors: 0, done: true });
    expect(w.synced).toEqual([]);
  });

  it("only asks about users that have a Stripe customer, and skips a customer Stripe no longer has", async () => {
    const w = world({
      customers: [
        { userId: "user_1", customerId: "cus_1", known: [] },
        { userId: "user_2", customerId: "cus_deleted", known: [] },
        { userId: "user_3", customerId: "cus_3", known: [] },
      ],
      lists: { cus_1: [], cus_deleted: "missing", cus_3: [stripeSub("sub_3", { userId: "user_3", customer: "cus_3" })] },
    });
    expect(await reconcileBilling({ deadline: far }, w.deps)).toEqual({ checked: 1, repaired: 1, revoked: 0, errors: 0, done: true });
    expect(w.listed).toEqual(["cus_1", "cus_deleted", "cus_3"]);
  });

  it("one failing customer is counted and the rest still run", async () => {
    const w = world({
      customers: [
        { userId: "user_1", customerId: "cus_1", known: [] },
        { userId: "user_2", customerId: "cus_2", known: [] },
      ],
      lists: { cus_1: new Error("stripe 500"), cus_2: [stripeSub("sub_2", { userId: "user_2", customer: "cus_2" })] },
    });
    expect(await reconcileBilling({ deadline: far }, w.deps)).toEqual({ checked: 1, repaired: 1, revoked: 0, errors: 1, done: true });
  });
});

describe("reconcileBilling: the deadline", () => {
  it("does nothing past the deadline and remembers to start at the beginning", async () => {
    const w = world({ rows: [mirrorRow("sub_1")], stripe: { sub_1: stripeSub("sub_1") }, tick: 10 });
    expect(await reconcileBilling({ deadline: 5 }, w.deps)).toEqual({ checked: 0, repaired: 0, revoked: 0, errors: 0, done: false });
    expect(w.fetchedIds).toEqual([]);
    expect(w.state.cursor).toEqual({ phase: "mirror", after: "" });
  });

  it("stops between two subscriptions and the next run carries on after the last one finished", async () => {
    const rows = ["sub_a", "sub_b", "sub_c", "sub_d"].map((id) => mirrorRow(id));
    const stripe = Object.fromEntries(rows.map((r) => [r.id, stripeSub(r.id)]));
    const customers = [{ userId: "user_1", customerId: "cus_1", known: rows.map((r) => r.id) }];
    // The clock is read before each batch and before each row: time is up before the third row.
    const first = world({ rows, stripe, customers, tick: 10 });
    const r1 = await reconcileBilling({ deadline: 35 }, first.deps);
    expect(r1).toMatchObject({ checked: 2, done: false });
    expect(first.fetchedIds).toEqual(["sub_a", "sub_b"]);
    expect(first.state.cursor).toEqual({ phase: "mirror", after: "sub_b" });

    const second = world({ rows, stripe, customers, cursor: first.state.cursor });
    const r2 = await reconcileBilling({ deadline: far }, second.deps);
    expect(r2).toEqual({ checked: 2, repaired: 0, revoked: 0, errors: 0, done: true });
    expect(second.fetchedIds).toEqual(["sub_c", "sub_d"]);
    expect(second.listed).toEqual(["cus_1"]);
    // Finished: the next run starts over.
    expect(second.state.cursor).toBeNull();
  });

  it("resumes inside the second pass too", async () => {
    const customers = ["user_a", "user_b", "user_c"].map((userId) => ({ userId, customerId: `cus_${userId}`, known: [] }));
    const w = world({ customers, cursor: { phase: "stripe", after: "user_a" } });
    expect(await reconcileBilling({ deadline: far }, w.deps)).toMatchObject({ done: true });
    expect(w.listed).toEqual(["cus_user_b", "cus_user_c"]);
    expect(w.fetchedIds).toEqual([]);
  });

  it("walks every batch of a long list", async () => {
    const rows = Array.from({ length: 120 }, (_, i) => mirrorRow(`sub_${String(i).padStart(3, "0")}`));
    const stripe = Object.fromEntries(rows.map((r) => [r.id, stripeSub(r.id)]));
    const w = world({ rows, stripe });
    expect(await reconcileBilling({ deadline: far }, w.deps)).toEqual({ checked: 120, repaired: 0, revoked: 0, errors: 0, done: true });
  });
});

describe("reconcileBilling: never throws", () => {
  it("a database failure ends the run with an error count, not an exception", async () => {
    const w = world({ rows: [mirrorRow("sub_1")], stripe: { sub_1: stripeSub("sub_1") } });
    w.deps.openRows = async () => {
      throw new Error("connection terminated");
    };
    const r = await reconcileBilling({ deadline: far }, w.deps);
    expect(r).toEqual({ checked: 0, repaired: 0, revoked: 0, errors: 1, done: false });
    expect(w.failures[0]).toMatch(/stopped: connection terminated/);
  });

  it("does nothing, and says it is done, where Stripe or the database is not set up", async () => {
    const w = world({ rows: [mirrorRow("sub_1")], stripe: { sub_1: stripeSub("sub_1") } });
    w.deps.configured = () => false;
    expect(await reconcileBilling({ deadline: far }, w.deps)).toEqual({ checked: 0, repaired: 0, revoked: 0, errors: 0, done: true });
    expect(w.fetchedIds).toEqual([]);
  });

  it("running twice changes nothing the second time", async () => {
    const w = world({ rows: [mirrorRow("sub_1")], stripe: { sub_1: stripeSub("sub_1", { status: "canceled" }) } });
    expect(await reconcileBilling({ deadline: far }, w.deps)).toMatchObject({ repaired: 1 });
    // The row is terminal now: the second run has nothing to read.
    expect(await reconcileBilling({ deadline: far }, w.deps)).toEqual({ checked: 0, repaired: 0, revoked: 0, errors: 0, done: true });
    expect(w.synced).toEqual(["sub_1"]);
  });
});
