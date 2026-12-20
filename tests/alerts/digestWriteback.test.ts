import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDb, names, type DbCall, type FakeDb } from "./fakeDb";

/**
 * Digests, around the send: each match is claimed for its digest before the email leaves; afterwards the digest is
 * marked as sent and its matches are closed, each write on its own; a period nothing was sent for is given back.
 * The database is a recorder (fakeDb.ts) whose writes a test can fail; mail is a stub.
 */

const h = vi.hoisted(() => ({
  db: vi.fn(),
  recordError: vi.fn<(...a: unknown[]) => Promise<void>>(async () => {}),
  sendEmailBatch: vi.fn<(...a: unknown[]) => Promise<string[]>>(async () => ["email_1"]),
  loadEventViews: vi.fn(),
  order: [] as string[],
  webhooks: vi.fn<(opts: { userId: string; plan: string; items: { matchId: number; ruleIds: string[]; event: unknown }[]; now: Date; deadline: number }) => Promise<{ posted: number; failed: number }>>(async () => ({ posted: 0, failed: 0 })),
}));

vi.mock("@/lib/db", async () => ({ db: h.db, hasDatabase: () => true, schema: await vi.importActual("@/lib/db/schema") }));
vi.mock("@/lib/errors", async () => ({ ...(await vi.importActual<typeof import("@/lib/errors")>("@/lib/errors")), recordError: h.recordError }));
vi.mock("@/lib/ops", () => ({ logOps: vi.fn(async () => {}) }));
vi.mock("@/lib/mail/send", () => ({ sendEmailBatch: h.sendEmailBatch }));
vi.mock("@/lib/mail/templates/digest", () => ({ digestEmail: (x: unknown) => x }));
vi.mock("@/lib/push/payload", () => ({ digestPayload: () => ({ kind: "digest", tag: "digest-1" }) }));
vi.mock("@/lib/push/server", () => ({ pushConfigured: () => false, enabledSubscriptionsFor: async () => new Map(), sendPushToRows: vi.fn() }));
vi.mock("@/lib/alerts/events", () => ({ loadEventViews: h.loadEventViews }));
vi.mock("@/lib/alerts/match", () => ({ entitlementsFor: async () => ({ plan: "pro" }) }));
vi.mock("@/lib/alerts/sources", () => ({ loadUserSources: async () => new Map(), loadEventTargets: async () => new Map() }));
vi.mock("@/lib/alerts/standing", () => ({ standingCadence: () => "daily" }));
vi.mock("@/lib/alerts/time", () => ({ digestDue: (cadence: string) => cadence === "daily", periodKey: () => "2026-12-20", safeZone: () => "UTC" }));
vi.mock("@/lib/alerts/unsubscribe", () => ({ unsubscribeLinks: () => ({ url: "https://patronwire.com/u", headers: {} }) }));
// What it posts and to whom is tests/alerts/webhookSend.test.ts; here: when the engine calls it, and with what.
vi.mock("@/lib/alerts/webhookSend", () => ({ deliverRuleWebhooks: h.webhooks }));
// The real helper, without its pauses between attempts.
vi.mock("@/lib/alerts/writeback", async () => {
  const actual = await vi.importActual<typeof import("@/lib/alerts/writeback")>("@/lib/alerts/writeback");
  return { ...actual, writeBack: (what: string, run: () => PromiseLike<unknown>, opts: import("@/lib/alerts/writeback").WriteBackOptions) => actual.writeBack(what, run, { ...opts, sleep: async () => {} }) };
});

import { sendDigests } from "@/lib/alerts/digest";

const now = new Date("2026-12-20T15:07:00Z");
const DIGEST_ID = 500;
const USER = { id: "user_a", email: "a@example.com", digestHour: 15, timezone: "UTC", emailOptOut: false };
const MATCHES = [11, 12].map((id) => ({ id, eventId: 100 + id, mode: "daily", reason: "Matches your rule", viaFollow: false, ruleIds: ["r1"] }));

const isLazyClose = (c: DbCall) => c.op === "update" && c.table === "matches" && c.set?.state === "digested" && Boolean(c.where?.sql.includes("exists"));
const isClaim = (c: DbCall) => c.op === "update" && c.table === "matches" && c.set?.digestId === DIGEST_ID && c.set?.state === undefined;
const isConfirm = (c: DbCall) => c.op === "update" && c.table === "digests";
const isClose = (c: DbCall) => c.op === "update" && c.table === "matches" && c.set?.state === "digested" && !c.where?.sql.includes("exists");
const isRelease = (c: DbCall) => c.op === "delete" && c.table === "digests";
const label = (c: DbCall) => (isLazyClose(c) ? "close-earlier" : isClaim(c) ? "claim" : isConfirm(c) ? "confirm" : isClose(c) ? "close" : isRelease(c) ? "release" : c.op === "insert" && c.table === "digests" ? "period" : `${c.op}:${c.table}`);

let fake: FakeDb;
/** Routes the engine's queries (who is due, the member, the period row, their matches); `fail` picks writes that break. */
function database(fail: (c: DbCall) => boolean = () => false): void {
  let selects = 0;
  fake = fakeDb((c) => {
    h.order.push(label(c));
    if (fail(c)) throw new Error("db down");
    if (c.op === "select" && c.table === "matches") return selects++ === 0 ? [{ userId: USER.id, mode: "daily" }] : MATCHES;
    if (c.op === "select" && c.table === "users") return [USER];
    if (c.op === "insert" && c.table === "digests") return [{ id: DIGEST_ID }];
    return [];
  });
  h.db.mockImplementation(() => fake.db);
}
const run = () => sendDigests({ deadline: Date.now() + 60_000, cache: new Map(), now });
const filed = () => h.recordError.mock.calls.map((c) => String(c[1]));
const writes = () => h.order.filter((x) => ["close-earlier", "period", "claim", "send", "confirm", "close", "release"].includes(x));

beforeEach(() => {
  h.db.mockReset();
  h.order.length = 0;
  h.recordError.mockClear();
  h.sendEmailBatch.mockReset();
  h.sendEmailBatch.mockImplementation(async () => {
    h.order.push("send");
    return ["email_1"];
  });
  h.loadEventViews.mockReset();
  h.loadEventViews.mockImplementation(async (ids: number[]) => new Map(ids.map((id) => [id, { title: `Event ${id}`, kind: "sponsorship", confidence: 90, payoutUsd: null }])));
  h.webhooks.mockReset();
  h.webhooks.mockImplementation(async () => {
    h.order.push("webhooks");
    return { posted: 0, failed: 0 };
  });
});

describe("digests: writes around the send", () => {
  it("claims the matches before the email leaves, then marks the digest sent and closes them", async () => {
    database();
    const stats = await run();
    expect(stats).toMatchObject({ due: 1, emails: 1, matches: 2, errors: 0 });
    expect(writes()).toEqual(["close-earlier", "period", "claim", "send", "confirm", "close"]);
    const claim = fake.calls.find(isClaim)!;
    expect(names(claim, 11, 12, "pending")).toBe(true);
    expect(fake.calls.find(isConfirm)!.set).toEqual({ matchCount: 2 });
    expect(names(fake.calls.find(isClose)!, 11, 12)).toBe(true);
    expect(h.recordError).not.toHaveBeenCalled();
  });

  it("matches that could not be closed after the send are filed; the digest is on record as sent", async () => {
    database(isClose);
    const stats = await run();
    expect(stats.emails).toBe(1);
    expect(stats.errors).toBe(1);
    expect(fake.calls.filter(isClose)).toHaveLength(3); // tried again before giving up
    expect(fake.calls.filter(isConfirm)).toHaveLength(1);
    expect(filed()).toEqual(["digest sent but its matches not closed: db down"]);
    expect(fake.calls.some(isRelease)).toBe(false);
    // The email's notification row is still written: one failed write does not skip the next.
    expect(fake.of("insert", "notifications")).toHaveLength(1);
  });

  it("the next digest first closes what an earlier, sent digest carried, so it cannot go out again", async () => {
    database();
    await run();
    const first = fake.calls.find((c) => c.op === "update" && c.table === "matches")!;
    expect(isLazyClose(first)).toBe(true);
    expect(first.set).toMatchObject({ state: "digested" });
    expect(first.where?.sql).toContain(`"matches"."digest_id" is not null`);
    expect(first.where?.sql).toContain(`exists (select 1 from "digests" where "digests"."id" = "matches"."digest_id" and "digests"."match_count" > 0)`);
    expect(names(first, USER.id, "pending")).toBe(true);
    // ...and it runs before this period's row is written and before its matches are read.
    expect(h.order.indexOf("close-earlier")).toBeLessThan(h.order.indexOf("period"));
    expect(h.order.indexOf("period")).toBeLessThan(h.order.lastIndexOf("select:matches"));
  });

  it("a failed send gives the period back and closes nothing", async () => {
    database();
    h.sendEmailBatch.mockReset();
    h.sendEmailBatch.mockRejectedValue(new Error("mail provider down"));
    const stats = await run();
    expect(stats).toMatchObject({ emails: 0, matches: 0, errors: 1 });
    expect(writes()).toEqual(["close-earlier", "period", "claim", "release"]);
    expect(names(fake.calls.find(isRelease)!, DIGEST_ID)).toBe(true);
    expect(filed()).toEqual(["digest batch send failed: mail provider down"]);
  });

  it("a period that could not be given back is filed, not swallowed", async () => {
    database(isRelease);
    h.sendEmailBatch.mockReset();
    h.sendEmailBatch.mockRejectedValue(new Error("mail provider down"));
    await run();
    expect(fake.calls.filter(isRelease)).toHaveLength(3);
    expect(filed()).toEqual(["digest batch send failed: mail provider down", "digest periods not released after nothing was sent: db down"]);
    expect(fake.calls.some(isClose)).toBe(false);
  });

  it("a digest that cannot be put together sends nothing and gives the period back", async () => {
    database();
    h.loadEventViews.mockRejectedValue(new Error("read failed"));
    const stats = await run();
    expect(stats.errors).toBe(1);
    expect(h.sendEmailBatch).not.toHaveBeenCalled();
    expect(writes()).toEqual(["close-earlier", "period", "release"]);
    expect(filed()).toEqual(["digest prepare failed: read failed"]);
  });

  it("no email leaves when the matches could not be claimed first", async () => {
    database(isClaim);
    const stats = await run();
    expect(stats.errors).toBe(1);
    expect(h.sendEmailBatch).not.toHaveBeenCalled();
    expect(writes()).toEqual(["close-earlier", "period", "claim", "release"]);
    expect(fake.calls.some(isConfirm)).toBe(false);
  });
});

describe("digests: the rules' webhooks", () => {
  it("are handed the digest's matches after it is marked sent and its matches are closed", async () => {
    database();
    h.webhooks.mockImplementation(async () => {
      h.order.push("webhooks");
      return { posted: 1, failed: 0 };
    });
    const deadline = Date.now() + 60_000;
    const stats = await sendDigests({ deadline, cache: new Map(), now });
    expect([...writes(), ...h.order.filter((x) => x === "webhooks")]).toEqual(["close-earlier", "period", "claim", "send", "confirm", "close", "webhooks"]);
    expect(h.order.indexOf("webhooks")).toBeGreaterThan(h.order.indexOf("close"));
    expect(h.webhooks).toHaveBeenCalledTimes(1);
    const [opts] = h.webhooks.mock.calls[0];
    expect(opts).toMatchObject({ userId: "user_a", plan: "pro", now, deadline });
    expect(opts.items.map((x) => [x.matchId, x.ruleIds])).toEqual([[11, ["r1"]], [12, ["r1"]]]);
    expect(opts.items[0].event).toMatchObject({ title: "Event 111" });
    expect(stats).toMatchObject({ emails: 1, webhooks: 1, webhooksFailed: 0, errors: 0 });
  });

  it("a digest that was not sent posts nothing: its matches go out, webhooks included, with the retry", async () => {
    database();
    h.sendEmailBatch.mockRejectedValueOnce(new Error("mail provider down"));
    await run();
    expect(fake.calls.some(isRelease)).toBe(true);
    expect(h.webhooks).not.toHaveBeenCalled();
  });

  it("a period that already went out posts nothing a second time", async () => {
    let selects = 0;
    fake = fakeDb((c) => {
      if (c.op === "select" && c.table === "matches") return selects++ === 0 ? [{ userId: USER.id, mode: "daily" }] : MATCHES;
      if (c.op === "select" && c.table === "users") return [USER];
      return []; // the period row already exists: the INSERT returns nothing
    });
    h.db.mockImplementation(() => fake.db);
    await run();
    expect(h.sendEmailBatch).not.toHaveBeenCalled();
    expect(h.webhooks).not.toHaveBeenCalled();
  });

  it("a webhook that fails is counted and changes nothing about the digest", async () => {
    database();
    h.webhooks.mockResolvedValue({ posted: 0, failed: 2 });
    const stats = await run();
    expect(stats).toMatchObject({ emails: 1, matches: 2, errors: 0, webhooks: 0, webhooksFailed: 2 });
  });
});
