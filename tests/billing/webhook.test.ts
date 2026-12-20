import { describe, expect, it, vi } from "vitest";
import { FAILURE_ALERT_EVERY_MS, alertWebhookFailure, processStripeEvent, throttle, type Handled, type WebhookDeps } from "@/lib/billing/webhook";

type E = { id: string; type: string };
const event: E = { id: "evt_1", type: "invoice.paid" };

/** A stripe_events table in memory, and the order things happened in. */
function harness(over: Partial<WebhookDeps<E>> = {}) {
  const recorded = new Set<string>();
  const order: string[] = [];
  const failures: unknown[] = [];
  const deps: WebhookDeps<E> = {
    seen: async (id) => {
      order.push("seen?");
      return recorded.has(id);
    },
    handle: async (): Promise<Handled> => {
      order.push("handle");
      return "handled";
    },
    record: async (e) => {
      order.push("record");
      recorded.add(e.id);
    },
    onFailure: async (_e, error) => {
      order.push("failure");
      failures.push(error);
    },
    onRecordFailure: async () => {
      order.push("record-failure");
    },
    ...over,
  };
  return { deps, recorded, order, failures };
}

describe("Stripe events are recorded only once their work is done", () => {
  it("handles first, records after", async () => {
    const h = harness();
    expect(await processStripeEvent(event, h.deps)).toEqual({ status: 200, body: { received: true } });
    expect(h.order).toEqual(["seen?", "handle", "record"]);
    expect(h.recorded.has("evt_1")).toBe(true);
  });

  it("answers a finished event as a duplicate without doing the work again", async () => {
    const h = harness();
    await processStripeEvent(event, h.deps);
    h.order.length = 0;
    expect(await processStripeEvent(event, h.deps)).toEqual({ status: 200, body: { duplicate: true } });
    expect(h.order).toEqual(["seen?"]);
  });

  it("a failed handler leaves nothing behind, so Stripe's retry is handled, not dropped as a duplicate", async () => {
    let attempts = 0;
    const h = harness({
      handle: async () => {
        attempts++;
        if (attempts === 1) throw new Error("deadlock detected");
        return "handled";
      },
    });
    expect(await processStripeEvent(event, h.deps)).toEqual({ status: 500, body: { error: "handler failed" } });
    expect(h.recorded.size).toBe(0);
    expect(h.order).toEqual(["seen?", "failure"]);
    expect((h.failures[0] as Error).message).toBe("deadlock detected");

    // Stripe sends it again.
    h.order.length = 0;
    expect(await processStripeEvent(event, h.deps)).toEqual({ status: 200, body: { received: true } });
    expect(attempts).toBe(2);
    expect(h.recorded.has("evt_1")).toBe(true);
  });

  it("a function killed between the work and the record costs one repeat of an idempotent handler, never a lost event", async () => {
    let handled = 0;
    let killed = true;
    const h = harness({
      handle: async () => {
        handled++;
        return "handled";
      },
    });
    const record = h.deps.record;
    // The first delivery did the work and died before its id was written.
    h.deps.record = async (e) => {
      if (killed) return;
      await record(e);
    };
    await processStripeEvent(event, h.deps);
    expect(handled).toBe(1);
    expect(h.recorded.size).toBe(0);

    // Stripe saw no answer and sends it again: the work runs once more and is recorded this time.
    killed = false;
    expect(await processStripeEvent(event, h.deps)).toEqual({ status: 200, body: { received: true } });
    expect(handled).toBe(2);
    expect(h.recorded.has("evt_1")).toBe(true);

    // From here on it is a duplicate.
    expect((await processStripeEvent(event, h.deps)).body).toEqual({ duplicate: true });
    expect(handled).toBe(2);
  });

  it("answers 200 when the work is done but the id could not be recorded", async () => {
    const h = harness({
      record: async () => {
        throw new Error("insert failed");
      },
    });
    expect(await processStripeEvent(event, h.deps)).toEqual({ status: 200, body: { received: true } });
    expect(h.order).toEqual(["seen?", "handle", "record-failure"]);
  });

  it("does not record an event that turned out to be another app's", async () => {
    const h = harness({ handle: async () => "ignored" });
    expect(await processStripeEvent(event, h.deps)).toEqual({ status: 200, body: { ignored: "other app" } });
    expect(h.recorded.size).toBe(0);
    expect(h.order).toEqual(["seen?"]);
  });

  it("asks Stripe to retry when even the duplicate check fails", async () => {
    const h = harness({
      seen: async () => {
        throw new Error("database is waking up");
      },
    });
    expect((await processStripeEvent(event, h.deps)).status).toBe(500);
    expect(h.order).toEqual(["failure"]);
    expect(h.recorded.size).toBe(0);
  });

  it("never throws, even when the failure hooks do", async () => {
    const h = harness({
      handle: async () => {
        throw new Error("boom");
      },
      onFailure: async () => {
        throw new Error("mail is down too");
      },
    });
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      expect((await processStripeEvent(event, h.deps)).status).toBe(500);
      const r = harness({
        record: async () => {
          throw new Error("insert failed");
        },
        onRecordFailure: async () => {
          throw new Error("and the log");
        },
      });
      expect((await processStripeEvent(event, r.deps)).status).toBe(200);
    } finally {
      quiet.mockRestore();
    }
  });
});

describe("the owner's failure alert", () => {
  const t0 = Date.parse("2026-12-20T10:00:00Z");

  it("names the event type and id in the subject", async () => {
    const notify = vi.fn(async () => undefined);
    const sent = await alertWebhookFailure({ id: "evt_42", type: "customer.subscription.deleted" }, "connection terminated", { notify, now: () => t0, allow: throttle() });
    expect(sent).toBe(true);
    expect(notify).toHaveBeenCalledTimes(1);
    const [subject, text] = notify.mock.calls[0] as unknown as [string, string];
    expect(subject).toBe("Stripe webhook failed: customer.subscription.deleted (evt_42)");
    expect(text).toContain("evt_42");
    expect(text).toContain("connection terminated");
  });

  it("sends at most one per event type per hour, however often Stripe retries", async () => {
    const notify = vi.fn(async () => undefined);
    const allow = throttle();
    const send = (id: string, type: string, at: number) => alertWebhookFailure({ id, type }, "boom", { notify, now: () => at, allow });
    expect(await send("evt_1", "invoice.paid", t0)).toBe(true);
    expect(await send("evt_1", "invoice.paid", t0 + 60_000)).toBe(false);
    expect(await send("evt_2", "invoice.paid", t0 + FAILURE_ALERT_EVERY_MS - 1)).toBe(false);
    // Another event type has its own hour.
    expect(await send("evt_3", "charge.refunded", t0 + 60_000)).toBe(true);
    // The hour is over.
    expect(await send("evt_4", "invoice.paid", t0 + FAILURE_ALERT_EVERY_MS)).toBe(true);
    expect(notify).toHaveBeenCalledTimes(3);
  });

  it("never throws when the email cannot be sent", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const notify = vi.fn(async () => {
        throw new Error("resend is down");
      });
      await expect(alertWebhookFailure({ id: "evt_9", type: "invoice.paid" }, "boom", { notify, now: () => t0, allow: throttle() })).resolves.toBe(false);
      const badClock = () => {
        throw new Error("no clock");
      };
      await expect(alertWebhookFailure({ id: "evt_9", type: "invoice.paid" }, "boom", { notify, now: badClock, allow: throttle() })).resolves.toBe(false);
    } finally {
      quiet.mockRestore();
    }
  });
});
