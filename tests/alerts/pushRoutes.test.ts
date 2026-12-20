import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDb, names, type FakeDb } from "./fakeDb";

/**
 * "Public traffic never touches Neon" for the push routes: what a signed-out browser (or its service worker) can
 * reach, and how much database each request is allowed. `db` is a recorder: a route that must not query has to leave
 * it uncalled.
 */

const h = vi.hoisted(() => ({
  db: vi.fn(),
  sessionUser: vi.fn(async (): Promise<{ id: string; email: string } | null> => null),
  ensureUser: vi.fn(async (): Promise<{ id: string; email: string } | null> => null),
  bufferError: vi.fn(async () => {}),
}));

vi.mock("@/lib/db", async () => ({ db: h.db, hasDatabase: () => true, schema: await vi.importActual("@/lib/db/schema") }));
vi.mock("@/lib/auth", () => ({
  sessionUser: h.sessionUser,
  ensureUser: h.ensureUser,
  unauthorized: () => Response.json({ error: "unauthorized" }, { status: 401 }),
}));
vi.mock("@/lib/admin/errorBuffer", () => ({ bufferError: h.bufferError }));

import { POST as subscribe } from "@/app/api/push/subscribe/route";
import { POST as unsubscribe } from "@/app/api/push/unsubscribe/route";
import { POST as receipt } from "@/app/api/push/receipt/route";
import { ANON_FORGET_PER_IP } from "@/lib/push/policy";
import { receiptToken } from "@/lib/push/receipt";

const SITE = "https://patronwire.com";
const ENDPOINT = "https://web.push.apple.com/QWERTYUIOPASDFGHJKL";
const MEMBER = { id: "user_a", email: "a@example.com" };
let fake: FakeDb;
let ipSeq = 0;
/** A fresh address per test: the in-memory budgets live as long as the module. */
const freshIp = () => `203.0.113.${++ipSeq}`;

function post(path: string, body: unknown, opts: { ip?: string; origin?: string | null } = {}): Request {
  const headers: Record<string, string> = { "content-type": "application/json", host: "patronwire.com", "x-forwarded-for": opts.ip ?? freshIp() };
  if (opts.origin !== null) headers.origin = opts.origin ?? SITE;
  return new Request(`${SITE}${path}`, { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) });
}

beforeEach(() => {
  fake = fakeDb();
  h.db.mockReset();
  h.db.mockImplementation(() => fake.db);
  h.sessionUser.mockReset();
  h.sessionUser.mockResolvedValue(null);
  h.ensureUser.mockReset();
  h.ensureUser.mockResolvedValue(null);
});

describe("POST /api/push/subscribe", () => {
  const body = { endpoint: ENDPOINT, keys: { p256dh: "p".repeat(87), auth: "a".repeat(22) }, platform: "unknown", standalone: true };

  it("answers 401 without touching the database when there is no session", async () => {
    const res = await subscribe(post("/api/push/subscribe", body));
    expect(res.status).toBe(401);
    expect(h.db).not.toHaveBeenCalled();
  });

  it("does not let a signed-out rotation report through either", async () => {
    const res = await subscribe(post("/api/push/subscribe", { ...body, oldEndpoint: "https://web.push.apple.com/OLDOLDOLDOLDOLDOLD" }));
    expect(res.status).toBe(401);
    expect(h.db).not.toHaveBeenCalled();
  });

  it("stores the subscription for the signed-in member", async () => {
    h.ensureUser.mockResolvedValue(MEMBER);
    const res = await subscribe(post("/api/push/subscribe", body));
    expect(res.status).toBe(200);
    const [insert] = fake.of("insert", "push_subscriptions");
    expect(insert.values).toMatchObject({ userId: MEMBER.id, endpoint: ENDPOINT });
  });
});

describe("POST /api/push/unsubscribe", () => {
  it("signed out: one DELETE by endpoint, nothing read, nothing returned", async () => {
    const res = await unsubscribe(post("/api/push/unsubscribe", { endpoint: ENDPOINT }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(fake.calls).toHaveLength(1);
    const [del] = fake.calls;
    expect(del).toMatchObject({ op: "delete", table: "push_subscriptions", returning: false });
    expect(del.where?.params).toEqual([ENDPOINT]);
  });

  it("signed out: refuses a request from another site before the database", async () => {
    for (const origin of ["https://evil.example", null]) {
      const res = await unsubscribe(post("/api/push/unsubscribe", { endpoint: ENDPOINT }, { origin }));
      expect(res.status).toBe(403);
    }
    expect(h.db).not.toHaveBeenCalled();
  });

  it("signed out: over the in-memory budget the database is not reached", async () => {
    const ip = freshIp();
    const statuses: number[] = [];
    for (let i = 0; i < ANON_FORGET_PER_IP + 4; i++) statuses.push((await unsubscribe(post("/api/push/unsubscribe", { endpoint: ENDPOINT }, { ip }))).status);
    expect(statuses.slice(0, ANON_FORGET_PER_IP).every((s) => s === 200)).toBe(true);
    expect(statuses.slice(ANON_FORGET_PER_IP).every((s) => s === 429)).toBe(true);
    expect(fake.calls).toHaveLength(ANON_FORGET_PER_IP);
  });

  it("answers a malformed body or an endpoint no push service issued without a query", async () => {
    expect((await unsubscribe(post("/api/push/unsubscribe", "{not json"))).status).toBe(400);
    expect((await unsubscribe(post("/api/push/unsubscribe", { endpoint: "nope" }))).status).toBe(400);
    const res = await unsubscribe(post("/api/push/unsubscribe", { endpoint: "https://attacker.example/push/abc" }));
    expect(res.status).toBe(200);
    expect(h.db).not.toHaveBeenCalled();
  });

  it("signed in: removes the endpoint from that member's devices only", async () => {
    h.sessionUser.mockResolvedValue(MEMBER);
    fake = fakeDb(() => [{ id: "sub_1" }]);
    const res = await unsubscribe(post("/api/push/unsubscribe", { endpoint: ENDPOINT }, { origin: null }));
    expect(await res.json()).toEqual({ ok: true, removed: 1 });
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]).toMatchObject({ op: "delete", table: "push_subscriptions", returning: true });
    expect(names(fake.calls[0], ENDPOINT, MEMBER.id)).toBe(true);
  });
});

describe("POST /api/push/receipt", () => {
  const KEY = "test-vapid-key-not-a-real-one";
  beforeEach(() => {
    process.env.VAPID_PRIVATE_KEY = KEY;
  });

  it("drops anything that is not a token we signed before the database", async () => {
    const forged = receiptToken("sub_1", [7], Date.now(), "another-key");
    for (const r of ["junk", forged, undefined]) {
      const res = await receipt(post("/api/push/receipt", { r }, { origin: null }));
      expect(res.status).toBe(204);
    }
    expect(h.db).not.toHaveBeenCalled();
  });

  it("marks the device and its notifications once per token: a replay costs no query", async () => {
    fake = fakeDb((c) => (c.table === "push_subscriptions" ? [{ userId: MEMBER.id }] : []));
    const r = receiptToken("sub_once", [7, 8], Date.now(), KEY);
    expect((await receipt(post("/api/push/receipt", { r }, { origin: null }))).status).toBe(204);
    expect(fake.of("update", "push_subscriptions")).toHaveLength(1);
    expect(fake.of("update", "notifications")).toHaveLength(1);
    expect(names(fake.of("update", "notifications")[0], MEMBER.id, 7, 8)).toBe(true);
    const before = fake.calls.length;
    for (let i = 0; i < 5; i++) expect((await receipt(post("/api/push/receipt", { r }, { origin: null }))).status).toBe(204);
    expect(fake.calls).toHaveLength(before);
  });

  it("takes a banner's receipt and its companion's report as two different posts", async () => {
    const r = receiptToken("sub_pair", [9], Date.now(), KEY);
    await receipt(post("/api/push/receipt", { r }, { origin: null }));
    const before = fake.calls.length;
    await receipt(post("/api/push/receipt", { r, seen: { b0: 1, b1: 1, m: 0 } }, { origin: null }));
    expect(fake.calls.length).toBe(before + 1);
    expect(fake.calls.at(-1)).toMatchObject({ op: "insert", table: "ops_log" });
    await receipt(post("/api/push/receipt", { r, seen: { b0: 1, b1: 1, m: 0 } }, { origin: null }));
    expect(fake.calls.length).toBe(before + 1);
  });
});
