import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDb, names, type DbCall, type FakeDb } from "./fakeDb";

/**
 * Instant alerts, after the send: a database write that fails once a push or an email has left must be filed, and
 * must not put the alert back in a queue that sends it again. The database is a recorder (fakeDb.ts) whose writes a
 * test can fail; push and mail are stubs.
 */

const h = vi.hoisted(() => ({
  db: vi.fn(),
  recordError: vi.fn<(...a: unknown[]) => Promise<void>>(async () => {}),
  sendEmail: vi.fn<(...a: unknown[]) => Promise<string>>(async () => "email_1"),
  sendPushToRows: vi.fn(),
  devices: [] as unknown[],
  webhooks: vi.fn<(opts: { userId: string; plan: string; items: { matchId: number; ruleIds: string[]; event: unknown }[]; now: Date; deadline: number }) => Promise<{ posted: number; failed: number }>>(async () => ({ posted: 0, failed: 0 })),
}));

vi.mock("@/lib/db", async () => ({ db: h.db, hasDatabase: () => true, schema: await vi.importActual("@/lib/db/schema") }));
vi.mock("@/lib/errors", async () => ({ ...(await vi.importActual<typeof import("@/lib/errors")>("@/lib/errors")), recordError: h.recordError }));
vi.mock("@/lib/ops", () => ({ logOps: vi.fn(async () => {}) }));
vi.mock("@/lib/mail/send", () => ({ sendEmail: h.sendEmail }));
vi.mock("@/lib/mail/templates/alert", () => ({ alertEmail: (x: unknown) => x }));
vi.mock("@/lib/push/payload", () => ({
  matchPayload: (x: { matchId: number }) => ({ kind: "match", tag: `m-${x.matchId}` }),
  batchPayload: () => ({ kind: "batch", tag: "batch-1" }),
}));
vi.mock("@/lib/push/server", () => ({
  pushConfigured: () => true,
  enabledSubscriptionsFor: async () => new Map([["user_a", h.devices]]),
  notifyPushStopped: vi.fn(async () => false),
  sendPushToRows: h.sendPushToRows,
}));
vi.mock("@/lib/alerts/events", () => ({ loadEventViews: async (ids: number[]) => new Map(ids.map((id) => [id, { title: `Event ${id}`, kind: "sponsorship", kindName: "Sponsorship", confidence: 90, payoutUsd: null, evidenceUrl: null }])) }));
vi.mock("@/lib/alerts/match", () => ({ entitlementsFor: async () => ({ plan: "pro" }) }));
vi.mock("@/lib/alerts/sources", () => ({ loadUserSources: async () => new Map(), loadEventTargets: async () => new Map() }));
vi.mock("@/lib/alerts/standing", () => ({ standingCadence: () => "instant", instantVerdict: () => ({ kind: "send" }), isFreeInstant: () => false }));
vi.mock("@/lib/alerts/unsubscribe", () => ({ unsubscribeLinks: () => ({ url: "https://patronwire.com/u", headers: {} }) }));
// What it posts and to whom is tests/alerts/webhookSend.test.ts; here: when the engine calls it, and with what.
vi.mock("@/lib/alerts/webhookSend", () => ({ deliverRuleWebhooks: h.webhooks }));
// The real helper, without its pauses between attempts.
vi.mock("@/lib/alerts/writeback", async () => {
  const actual = await vi.importActual<typeof import("@/lib/alerts/writeback")>("@/lib/alerts/writeback");
  return { ...actual, writeBack: (what: string, run: () => PromiseLike<unknown>, opts: import("@/lib/alerts/writeback").WriteBackOptions) => actual.writeBack(what, run, { ...opts, sleep: async () => {} }) };
});

import { sendInstantAlerts } from "@/lib/alerts/deliver";

const now = new Date("2026-12-20T15:07:00Z");
const day = 86_400_000;
const PHONE = { id: "sub_1", userId: "user_a", platform: "ios", standalone: true, createdAt: new Date(now.getTime() - 30 * day), lastSentAt: new Date(now.getTime() - day), lastDeliveredAt: new Date(now.getTime() - day), disabledAt: null };
const USER = { id: "user_a", email: "a@example.com", emailWithPush: false, emailOptOut: false, freeInstantUsedAt: null };
const due = (ids: number[]) => ids.map((id) => ({ id, userId: "user_a", eventId: 100 + id, reason: "Matches your rule", viaFollow: false, ruleIds: ["r1"], createdAt: now }));
const pushOk = { sent: 1, failed: 0, disabled: 0, firstId: "sub_1", errors: [], disabledRows: [] };

let fake: FakeDb;
/** Routes the engine's queries: the due matches, the member, the claim; `fail` picks the writes that break. */
function database(ids: number[], fail: (c: DbCall) => boolean = () => false): FakeDb {
  fake = fakeDb((c) => {
    if (fail(c)) throw new Error("db down");
    if (c.op === "select" && c.table === "matches") return due(ids);
    if (c.op === "select" && c.table === "users") return [USER];
    if (c.op === "update" && c.table === "matches" && c.set?.state === "sending") return ids.map((id) => ({ id }));
    return [];
  });
  h.db.mockImplementation(() => fake.db);
  return fake;
}
const run = () => sendInstantAlerts({ deadline: Date.now() + 60_000, cache: new Map(), now });
const isSettle = (c: DbCall) => c.op === "update" && c.table === "matches" && (c.set?.state === "sent" || c.set?.state === "coalesced") && !c.where?.sql.includes("exists");
/** Back to 'pending' by id: a match queued for another send (the sweep of stale claims names no ids). */
const isRequeue = (c: DbCall) => c.op === "update" && c.table === "matches" && c.set?.state === "pending" && Boolean(c.where?.sql.includes('"id" in ('));
const isNotifications = (c: DbCall) => c.op === "insert" && c.table === "notifications";
const filed = () => h.recordError.mock.calls.map((c) => String(c[1]));

beforeEach(() => {
  h.db.mockReset();
  h.recordError.mockClear();
  h.sendEmail.mockClear();
  h.sendPushToRows.mockReset();
  h.sendPushToRows.mockResolvedValue(pushOk);
  h.devices = [PHONE];
  h.webhooks.mockReset();
  h.webhooks.mockResolvedValue({ posted: 0, failed: 0 });
});

describe("instant alerts: writes after the send", () => {
  it("claims before sending, then closes the match and saves its notification", async () => {
    database([1]);
    const stats = await run();
    expect(stats).toMatchObject({ pushed: 1, emailed: 0, errors: 0 });
    const claim = fake.calls.findIndex((c) => c.set?.state === "sending");
    const settle = fake.calls.findIndex(isSettle);
    const saved = fake.calls.findIndex(isNotifications);
    expect(claim).toBeGreaterThan(-1);
    expect(settle).toBeGreaterThan(claim);
    expect(saved).toBeGreaterThan(settle);
    expect(names(fake.calls[settle], 1)).toBe(true);
    expect(fake.calls[saved].values).toEqual([expect.objectContaining({ matchId: 1, channel: "push", status: "sent" })]);
    expect(fake.calls.some(isRequeue)).toBe(false);
    expect(h.recordError).not.toHaveBeenCalled();
  });

  it("a match that was pushed but could not be marked sent is filed and not queued again", async () => {
    database([1], isSettle);
    const stats = await run();
    expect(stats.pushed).toBe(1);
    expect(stats.errors).toBe(1);
    expect(fake.calls.filter(isSettle)).toHaveLength(3); // tried again before giving up
    expect(filed()).toEqual(["instant alerts sent but not marked sent: db down"]);
    // Its 'sent' notification is still saved: the next cycle closes the match from it instead of re-sending.
    expect(fake.calls.filter(isNotifications)).toHaveLength(1);
    expect(fake.calls.some(isRequeue)).toBe(false);
    expect(h.sendPushToRows).toHaveBeenCalledTimes(1);
  });

  it("a notification row that could not be saved is filed; the match is closed all the same", async () => {
    database([1], isNotifications);
    const stats = await run();
    expect(stats.errors).toBe(1);
    expect(fake.calls.filter(isSettle)).toHaveLength(1);
    expect(fake.calls.filter(isNotifications)).toHaveLength(1); // an INSERT is not repeated while the match is closed
    expect(filed()).toEqual(["instant alert notifications not saved: db down"]);
    expect(fake.calls.some(isRequeue)).toBe(false);
  });

  it("with every write failing after the send, nothing is queued for another send in this run", async () => {
    database([1], (c) => isSettle(c) || isNotifications(c));
    const stats = await run();
    expect(stats.errors).toBe(1);
    expect(fake.calls.filter(isNotifications)).toHaveLength(3); // the only proof left: retried
    expect(filed()).toEqual(["instant alerts sent but not marked sent: db down", "instant alert notifications not saved: db down"]);
    expect(fake.calls.some(isRequeue)).toBe(false);
  });

  it("a failure after one of two pushes queues only the match that reached nobody", async () => {
    database([1, 2]);
    h.sendPushToRows.mockResolvedValueOnce(pushOk).mockRejectedValueOnce(new Error("push library blew up"));
    const stats = await run();
    expect(stats.errors).toBe(1);
    expect(filed()[0]).toContain("instant alerts for a user failed: push library blew up");
    const closed = fake.calls.filter(isSettle);
    const requeued = fake.calls.filter(isRequeue);
    expect(closed).toHaveLength(1);
    expect(names(closed[0], 1)).toBe(true);
    expect(names(closed[0], 2)).toBe(false);
    expect(requeued).toHaveLength(1);
    expect(requeued[0].set).toMatchObject({ state: "pending", mode: "weekly" });
    expect(names(requeued[0], 2)).toBe(true);
    expect(names(requeued[0], 1)).toBe(false);
  });

  it("an email that was sent counts as delivered when a later write fails", async () => {
    h.devices = [];
    database([1], isSettle);
    const stats = await run();
    expect(h.sendEmail).toHaveBeenCalledTimes(1);
    expect(stats.emailed).toBe(1);
    expect(fake.calls.some(isRequeue)).toBe(false);
    expect(fake.calls.filter(isNotifications)[0].values).toEqual([expect.objectContaining({ matchId: 1, channel: "email", status: "sent" })]);
  });

  it("an alert no channel delivered goes to the digest, as before", async () => {
    h.devices = [];
    h.sendEmail.mockRejectedValueOnce(new Error("mail provider down"));
    database([1]);
    const stats = await run();
    expect(stats).toMatchObject({ pushed: 0, emailed: 0, demoted: 1 });
    const requeued = fake.calls.filter(isRequeue);
    expect(requeued).toHaveLength(1);
    expect(requeued[0].set).toMatchObject({ state: "pending", mode: "daily" });
    expect(fake.calls.some(isSettle)).toBe(false);
  });
});

describe("instant alerts: the rules' webhooks", () => {
  it("are handed every claimed match once push and email are settled, with the member's plan and the pass's deadline", async () => {
    database([1, 2]);
    let settledFirst = false;
    h.webhooks.mockImplementation(async () => {
      settledFirst = fake.calls.some(isSettle) && fake.calls.some(isNotifications);
      return { posted: 1, failed: 0 };
    });
    const deadline = Date.now() + 60_000;
    const stats = await sendInstantAlerts({ deadline, cache: new Map(), now });
    expect(h.webhooks).toHaveBeenCalledTimes(1);
    const [opts] = h.webhooks.mock.calls[0];
    expect(opts).toMatchObject({ userId: "user_a", plan: "pro", now, deadline });
    expect(opts.items.map((x) => [x.matchId, x.ruleIds])).toEqual([[1, ["r1"]], [2, ["r1"]]]);
    expect(opts.items[0].event).toMatchObject({ title: "Event 101" });
    expect(settledFirst).toBe(true);
    expect(stats).toMatchObject({ pushed: 2, webhooks: 1, webhooksFailed: 0, errors: 0 });
  });

  it("a webhook that fails changes nothing about what was pushed", async () => {
    database([1]);
    h.webhooks.mockResolvedValue({ posted: 0, failed: 1 });
    const stats = await run();
    expect(stats).toMatchObject({ pushed: 1, errors: 0, webhooks: 0, webhooksFailed: 1 });
    expect(fake.calls.some(isRequeue)).toBe(false);
  });

  it("a match no push or email delivered is still handed to its rule's webhook", async () => {
    h.devices = [];
    h.sendEmail.mockRejectedValueOnce(new Error("mail provider down"));
    database([1]);
    await run();
    expect(h.webhooks).toHaveBeenCalledTimes(1);
    expect(h.webhooks.mock.calls[0][0].items.map((x) => x.matchId)).toEqual([1]);
  });

  it("matches another run claimed first are not handed over", async () => {
    fake = fakeDb((c) => {
      if (c.op === "select" && c.table === "matches") return due([1]);
      if (c.op === "select" && c.table === "users") return [USER];
      return []; // the claim returns no row: somebody else has it
    });
    h.db.mockImplementation(() => fake.db);
    await run();
    expect(h.sendPushToRows).not.toHaveBeenCalled();
    expect(h.webhooks).not.toHaveBeenCalled();
  });

  it("a push that blows up mid-batch does not reach the webhooks, and the webhooks are not what requeues", async () => {
    database([1]);
    h.sendPushToRows.mockRejectedValueOnce(new Error("push library blew up"));
    await run();
    expect(h.webhooks).not.toHaveBeenCalled();
  });
});

describe("instant alerts: claims left in 'sending'", () => {
  it("closes those with a sent notification before moving the rest to the weekly digest", async () => {
    fake = fakeDb(() => []);
    h.db.mockImplementation(() => fake.db);
    await run();
    const [close, release] = fake.calls;
    expect(close).toMatchObject({ op: "update", table: "matches", set: { state: "sent" } });
    expect(close.where?.sql).toContain(`exists (select 1 from "notifications" where "notifications"."match_id" = "matches"."id" and "notifications"."status" = 'sent' and "notifications"."channel" <> 'webhook')`);
    expect(close.where?.params).toContain("sending");
    expect(release).toMatchObject({ op: "update", table: "matches", set: { state: "pending", mode: "weekly" } });
    expect(release.where?.sql).not.toContain("exists");
    expect(release.where?.params).toContain("sending");
  });
});
