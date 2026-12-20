import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDb, type DbCall, type FakeDb } from "./fakeDb";

/**
 * lib/push/server.ts around a send: bookkeeping that fails after the push service accepted a push must not turn the
 * send into a failure for the caller, and the "notifications stopped" email is claimed before it is sent.
 */

const h = vi.hoisted(() => ({
  db: vi.fn(),
  recordError: vi.fn<(...a: unknown[]) => Promise<void>>(async () => {}),
  sendNotification: vi.fn<(...a: unknown[]) => Promise<{ statusCode: number }>>(async () => ({ statusCode: 201 })),
  sendEmail: vi.fn<(...a: unknown[]) => Promise<string>>(async () => "email_1"),
  pushMessagesFor: vi.fn<(...a: unknown[]) => { body: string }[]>(() => [{ body: "{}" }]),
  order: [] as string[],
}));

vi.mock("web-push", () => ({ default: { sendNotification: h.sendNotification } }));
vi.mock("@/lib/db", async () => ({ db: h.db, hasDatabase: () => true, schema: await vi.importActual("@/lib/db/schema") }));
vi.mock("@/lib/errors", async () => ({ ...(await vi.importActual<typeof import("@/lib/errors")>("@/lib/errors")), recordError: h.recordError }));
vi.mock("@/lib/ops", () => ({ logOps: vi.fn(async () => {}) }));
vi.mock("@/lib/mail/send", () => ({ sendEmail: h.sendEmail }));
vi.mock("@/lib/push/payload", () => ({ pushMessagesFor: h.pushMessagesFor }));

import { notifyPushStopped, sendPushToRows, type PushRow } from "@/lib/push/server";

const now = new Date("2026-12-20T15:07:00Z");
const row = (id: string): PushRow => ({ id, userId: "user_a", endpoint: `https://web.push.apple.com/${id}-QWERTYUIOPASDFGH`, p256dh: "p", auth: "a", platform: "ios", failCount: 0 }) as PushRow;
const payload = { kind: "match", tag: "m-1", title: "t", body: "b", url: "/dashboard" } as Parameters<typeof sendPushToRows>[1];
const filed = () => h.recordError.mock.calls.map((c) => String(c[1]));

let fake: FakeDb;
function database(answer: (c: DbCall) => unknown = () => []): void {
  fake = fakeDb((c) => {
    h.order.push(`${c.op}:${c.table}`);
    return answer(c);
  });
  h.db.mockImplementation(() => fake.db);
}

beforeEach(() => {
  // Made-up values: pushConfigured() only asks whether both are set.
  process.env.VAPID_PUBLIC_KEY = "test-public-key";
  process.env.VAPID_PRIVATE_KEY = "test-private-key-not-a-real-one";
  h.order.length = 0;
  h.db.mockReset();
  h.recordError.mockClear();
  h.sendNotification.mockReset();
  h.sendNotification.mockResolvedValue({ statusCode: 201 });
  h.sendEmail.mockReset();
  h.sendEmail.mockImplementation(async () => {
    h.order.push("email");
    return "email_1";
  });
  h.pushMessagesFor.mockReset();
  h.pushMessagesFor.mockReturnValue([{ body: "{}" }]);
});

describe("sendPushToRows", () => {
  it("reports a push as sent even when the device row could not be updated afterwards", async () => {
    database((c) => {
      if (c.op === "update" && c.table === "push_subscriptions") throw new Error("db down");
      return [];
    });
    const r = await sendPushToRows([row("sub_1")], payload, { ids: [1] });
    expect(r).toMatchObject({ sent: 1, failed: 0, firstId: "sub_1" });
    expect(filed()).toEqual(["push device row not updated after a send: db down"]);
  });

  it("keeps a gone device's result when switching the row off fails", async () => {
    database((c) => {
      if (c.op === "update") throw new Error("db down");
      return [];
    });
    h.sendNotification.mockRejectedValue(Object.assign(new Error("gone"), { statusCode: 410 }));
    const r = await sendPushToRows([row("sub_1")], payload);
    expect(r).toMatchObject({ sent: 0, failed: 1, disabled: 1 });
    expect(r.disabledRows.map((x) => x.id)).toEqual(["sub_1"]);
  });

  it("one device whose message cannot be built does not reject the call for the others", async () => {
    database();
    h.pushMessagesFor.mockImplementation((r: unknown) => {
      if ((r as PushRow).id === "sub_bad") throw new Error("cannot build");
      return [{ body: "{}" }];
    });
    const r = await sendPushToRows([row("sub_bad"), row("sub_ok")], payload);
    expect(r).toMatchObject({ sent: 1, failed: 1, firstId: "sub_ok" });
    expect(h.sendNotification).toHaveBeenCalledTimes(1);
    expect(filed()).toEqual(["push to a device failed unexpectedly: cannot build"]);
  });
});

describe("notifyPushStopped", () => {
  const quiet = [{ ...row("sub_1"), disabledAt: now }] as PushRow[];
  const lastTold = new Date("2026-10-01T00:00:00Z");

  it("claims the notice before sending it", async () => {
    database((c) => (c.op === "select" ? [{ at: lastTold, optOut: false }] : c.op === "update" ? [{ id: "user_a" }] : []));
    expect(await notifyPushStopped("user_a", "a@example.com", quiet, now)).toBe(true);
    expect(h.order.slice(0, 3)).toEqual(["select:users", "update:users", "email"]);
    const claim = fake.of("update", "users")[0];
    expect(claim.set).toEqual({ pushStoppedNotifiedAt: now });
    expect(claim.returning).toBe(true);
    expect(fake.of("update", "users")).toHaveLength(1); // nothing is written after the send
  });

  it("sends nothing when another run already claimed it, or it was sent this month", async () => {
    database((c) => (c.op === "select" ? [{ at: lastTold, optOut: false }] : []));
    expect(await notifyPushStopped("user_a", "a@example.com", quiet, now)).toBe(false);
    database((c) => (c.op === "select" ? [{ at: new Date(now.getTime() - 86_400_000), optOut: false }] : [{ id: "user_a" }]));
    expect(await notifyPushStopped("user_a", "a@example.com", quiet, now)).toBe(false);
    expect(h.sendEmail).not.toHaveBeenCalled();
  });

  it("gives the claim back when the email fails", async () => {
    database((c) => (c.op === "select" ? [{ at: lastTold, optOut: false }] : c.op === "update" ? [{ id: "user_a" }] : []));
    h.sendEmail.mockReset();
    h.sendEmail.mockRejectedValue(new Error("mail provider down"));
    expect(await notifyPushStopped("user_a", "a@example.com", quiet, now)).toBe(false);
    const updates = fake.of("update", "users");
    expect(updates).toHaveLength(2);
    expect(updates[1].set).toEqual({ pushStoppedNotifiedAt: lastTold });
    expect(filed()).toEqual(["push stopped email failed: mail provider down"]);
  });
});
