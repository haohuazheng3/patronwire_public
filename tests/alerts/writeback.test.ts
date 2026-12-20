import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/errors", async () => ({ ...(await vi.importActual<typeof import("@/lib/errors")>("@/lib/errors")), recordError: vi.fn(async () => {}) }));

import { splitClaimed, writeBack, WRITE_BACK_DELAYS_MS } from "@/lib/alerts/writeback";

const opts = () => {
  const record = vi.fn<(...a: unknown[]) => Promise<void>>(async () => {});
  const sleep = vi.fn<(ms: number) => Promise<void>>(async () => {});
  return { record, sleep, route: "alerts/instant", sample: { userId: "u1" } };
};

describe("writeBack", () => {
  it("runs once when the write goes through", async () => {
    const o = opts();
    const run = vi.fn(async () => {});
    expect(await writeBack("x", run, o)).toBe(true);
    expect(run).toHaveBeenCalledTimes(1);
    expect(o.sleep).not.toHaveBeenCalled();
    expect(o.record).not.toHaveBeenCalled();
  });

  it("tries again after a failure and reports nothing once it succeeds", async () => {
    const o = opts();
    const run = vi.fn(async () => {}).mockRejectedValueOnce(new Error("connection terminated"));
    expect(await writeBack("x", run, o)).toBe(true);
    expect(run).toHaveBeenCalledTimes(2);
    expect(o.sleep.mock.calls.map((c) => c[0])).toEqual([WRITE_BACK_DELAYS_MS[0]]);
    expect(o.record).not.toHaveBeenCalled();
  });

  it("files the failure under its own message and never throws", async () => {
    const o = opts();
    const run = vi.fn(async () => {
      throw new Error("db down");
    });
    expect(await writeBack("instant alerts sent but not marked sent", run, o)).toBe(false);
    expect(run).toHaveBeenCalledTimes(WRITE_BACK_DELAYS_MS.length + 1);
    expect(o.record).toHaveBeenCalledTimes(1);
    expect(o.record).toHaveBeenCalledWith("cron", "instant alerts sent but not marked sent: db down", { userId: "u1", attempts: 3 }, { route: "alerts/instant" });
  });

  it("makes a single attempt when told not to repeat the write", async () => {
    const o = opts();
    const run = vi.fn(async () => {
      throw new Error("db down");
    });
    expect(await writeBack("x", run, { ...o, delaysMs: [] })).toBe(false);
    expect(run).toHaveBeenCalledTimes(1);
    expect(o.record).toHaveBeenCalledTimes(1);
  });

  it("does not throw when the error inbox is down too", async () => {
    const o = opts();
    o.record.mockRejectedValue(new Error("inbox down"));
    await expect(writeBack("x", async () => Promise.reject(new Error("db down")), o)).resolves.toBe(false);
  });
});

describe("splitClaimed", () => {
  it("queues again only what reached nobody", () => {
    expect(splitClaimed([1, 2, 3, 4], new Set([2, 4]))).toEqual({ requeue: [1, 3], close: [2, 4] });
    expect(splitClaimed([1, 2], new Set())).toEqual({ requeue: [1, 2], close: [] });
    expect(splitClaimed([1, 2], new Set([1, 2, 9]))).toEqual({ requeue: [], close: [1, 2] });
  });
});
