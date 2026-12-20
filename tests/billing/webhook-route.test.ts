import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The webhook route itself, with Stripe, Postgres and the billing I/O replaced: what is written to stripe_events,
 * and when, for a handler that succeeds, fails, or meets another app's object.
 */

const h = vi.hoisted(() => ({
  /** stripe_events, in memory. */
  recorded: new Set<string>(),
  order: [] as string[],
  selectFails: false,
  insertFails: false,
  sync: vi.fn(),
  retrieve: vi.fn(),
  chargeReversed: vi.fn(),
  disputeOpened: vi.fn(),
  notify: vi.fn(),
  recordError: vi.fn(),
  /** The event id the route is asking stripe_events about (the fake cannot read drizzle's WHERE). */
  current: "",
}));

vi.mock("@/lib/db", async () => ({
  schema: await vi.importActual("@/lib/db/schema"),
  hasDatabase: () => true,
  db: () => ({
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => {
            h.order.push("seen?");
            if (h.selectFails) throw new Error("database is waking up");
            return h.recorded.has(h.current) ? [{ id: h.current }] : [];
          },
        }),
      }),
    }),
    insert: () => ({
      values: (v: { id: string }) => ({
        onConflictDoNothing: async () => {
          h.order.push("record");
          if (h.insertFails) throw new Error("insert failed");
          h.recorded.add(v.id);
        },
      }),
    }),
  }),
}));
vi.mock("@/lib/stripe", () => ({
  stripeConfigured: () => true,
  // The signature check is Stripe's library; here the body is the event.
  stripe: () => ({ webhooks: { constructEvent: (body: string) => JSON.parse(body) } }),
}));
vi.mock("@/lib/billing", () => ({
  chargeReversed: h.chargeReversed,
  disputeOpened: h.disputeOpened,
  restoreLapsedUpgrade: vi.fn(),
  retrieveSubscription: h.retrieve,
  syncSubscription: h.sync,
}));
vi.mock("@/lib/mail/send", () => ({ notifyOwner: h.notify }));
vi.mock("@/lib/errors", () => ({ recordError: h.recordError, errorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)) }));
vi.mock("@/lib/ops", () => ({ logOps: vi.fn() }));

import { POST } from "@/app/api/stripe/webhook/route";

const ours = { app: "patronwire", userId: "user_1" };

async function deliver(event: { id: string; type: string; data: { object: Record<string, unknown> } }) {
  h.current = event.id;
  const res = await POST(new Request("https://patronwire.com/api/stripe/webhook", { method: "POST", headers: { "stripe-signature": "t=1,v1=x" }, body: JSON.stringify(event) }));
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

const subscriptionEvent = (id: string, type = "customer.subscription.updated") => ({ id, type, data: { object: { id: "sub_1", status: "active", metadata: ours } } });

describe("POST /api/stripe/webhook", () => {
  beforeEach(() => {
    process.env.STRIPE_WEBHOOK_SECRET = "test-signing-secret";
    h.recorded.clear();
    h.order.length = 0;
    h.selectFails = false;
    h.insertFails = false;
    for (const f of [h.sync, h.retrieve, h.chargeReversed, h.disputeOpened, h.notify, h.recordError]) f.mockReset();
    h.retrieve.mockResolvedValue(null); // no read permission: the payload is mirrored
    h.sync.mockImplementation(async () => {
      h.order.push("sync");
      return { ok: true };
    });
  });

  it("mirrors the subscription, and only then records the event id", async () => {
    expect(await deliver(subscriptionEvent("evt_ok"))).toEqual({ status: 200, body: { received: true } });
    expect(h.order).toEqual(["seen?", "sync", "record"]);
    expect(h.recorded.has("evt_ok")).toBe(true);
  });

  it("answers a recorded event as a duplicate without handling it again", async () => {
    await deliver(subscriptionEvent("evt_dup"));
    h.sync.mockClear();
    expect(await deliver(subscriptionEvent("evt_dup"))).toEqual({ status: 200, body: { duplicate: true } });
    expect(h.sync).not.toHaveBeenCalled();
  });

  it("a failed handler records nothing, emails the owner, answers 500 — and the retry is handled", async () => {
    h.sync.mockRejectedValueOnce(new Error("deadlock detected"));
    const type = "customer.subscription.deleted";
    expect(await deliver(subscriptionEvent("evt_fail", type))).toEqual({ status: 500, body: { error: "handler failed" } });
    expect(h.recorded.has("evt_fail")).toBe(false);
    expect(h.order).not.toContain("record");
    expect(h.recordError).toHaveBeenCalledWith("server", `stripe webhook ${type}: deadlock detected`, { eventId: "evt_fail" }, { route: "/api/stripe/webhook" });
    expect(h.notify).toHaveBeenCalledTimes(1);
    expect(h.notify.mock.calls[0][0]).toBe(`Stripe webhook failed: ${type} (evt_fail)`);

    // Stripe sends it again: this time it is handled and recorded, not dropped as a duplicate.
    expect(await deliver(subscriptionEvent("evt_fail", type))).toEqual({ status: 200, body: { received: true } });
    expect(h.recorded.has("evt_fail")).toBe(true);
  });

  it("emails at most once an hour per event type while Stripe keeps retrying", async () => {
    h.sync.mockRejectedValue(new Error("still broken"));
    const type = "customer.subscription.pending_update_applied";
    for (const id of ["evt_r1", "evt_r1", "evt_r2"]) expect((await deliver(subscriptionEvent(id, type))).status).toBe(500);
    expect(h.notify).toHaveBeenCalledTimes(1);
    // Every failure is still counted in the error inbox.
    expect(h.recordError).toHaveBeenCalledTimes(3);
  });

  it("answers 500 when stripe_events cannot be read, without touching the subscription", async () => {
    h.selectFails = true;
    expect((await deliver(subscriptionEvent("evt_db", "customer.subscription.created"))).status).toBe(500);
    expect(h.sync).not.toHaveBeenCalled();
  });

  it("answers 200 when the work is done but the id could not be recorded", async () => {
    h.insertFails = true;
    expect(await deliver(subscriptionEvent("evt_norecord"))).toEqual({ status: 200, body: { received: true } });
    expect(h.sync).toHaveBeenCalledTimes(1);
    expect(h.recordError).toHaveBeenCalledTimes(1);
    expect(h.recordError.mock.calls[0][3]).toMatchObject({ severity: "warn" });
  });

  it("ignores other apps' subscriptions and unhandled event types before any database work", async () => {
    expect(await deliver({ id: "evt_other", type: "customer.subscription.updated", data: { object: { id: "sub_x", metadata: { app: "otherapp" } } } })).toEqual({ status: 200, body: { ignored: "other app" } });
    expect(await deliver({ id: "evt_type", type: "customer.created", data: { object: { id: "cus_1", metadata: ours } } })).toEqual({ status: 200, body: { ignored: "event type" } });
    expect(h.order).toEqual([]);
  });

  it("charge.refunded is handled although a charge carries no app tag", async () => {
    h.chargeReversed.mockResolvedValue({ result: "revoked", userId: "user_1", subscriptionId: "sub_1" });
    const charge = { id: "ch_1", amount: 2000, amount_refunded: 2000, customer: "cus_1", metadata: {} };
    expect(await deliver({ id: "evt_refund", type: "charge.refunded", data: { object: charge } })).toEqual({ status: 200, body: { received: true } });
    expect(h.chargeReversed).toHaveBeenCalledWith(charge, "refund");
    expect(h.recorded.has("evt_refund")).toBe(true);
  });

  it("a refund on another app's customer is ignored and not recorded", async () => {
    h.chargeReversed.mockResolvedValue({ result: "ignored" });
    expect(await deliver({ id: "evt_refund_other", type: "charge.refunded", data: { object: { id: "ch_2", amount: 900, amount_refunded: 900, customer: "cus_other", metadata: {} } } })).toEqual({
      status: 200,
      body: { ignored: "other app" },
    });
    expect(h.recorded.has("evt_refund_other")).toBe(false);
  });

  it("charge.dispute.created goes to the dispute handler", async () => {
    h.disputeOpened.mockResolvedValue({ result: "revoked", userId: "user_1", subscriptionId: "sub_1" });
    const dispute = { id: "dp_1", charge: "ch_1", metadata: {} };
    expect(await deliver({ id: "evt_dispute", type: "charge.dispute.created", data: { object: dispute } })).toEqual({ status: 200, body: { received: true } });
    expect(h.disputeOpened).toHaveBeenCalledWith(dispute);
    expect(h.recorded.has("evt_dispute")).toBe(true);
  });

  it("a refund that could not be acted on is retried by Stripe", async () => {
    h.chargeReversed.mockRejectedValue(new Error("stripe is down"));
    expect((await deliver({ id: "evt_refund_fail", type: "charge.refunded", data: { object: { id: "ch_3", amount: 1000, amount_refunded: 1000, customer: "cus_1" } } })).status).toBe(500);
    expect(h.recorded.has("evt_refund_fail")).toBe(false);
  });

  it("refuses a request without a signature", async () => {
    const res = await POST(new Request("https://patronwire.com/api/stripe/webhook", { method: "POST", body: "{}" }));
    expect(res.status).toBe(400);
  });
});
