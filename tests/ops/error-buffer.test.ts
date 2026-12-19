import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Anonymous error reports (browser /api/errors, server onRequestError on public pages) are counted in memory and
 * written to the object store in batches — never to Neon. Folding them into error_groups is bounded.
 */

const h = vi.hoisted(() => ({
  db: vi.fn(),
  putJson: vi.fn(),
  listKeys: vi.fn(),
  getJson: vi.fn(),
  deleteKey: vi.fn(),
}));

vi.mock("@/lib/db", async () => ({ db: h.db, hasDatabase: () => true, schema: await vi.importActual("@/lib/db/schema") }));
vi.mock("@/lib/readmodel/store", () => ({ putJson: h.putJson, listKeys: h.listKeys, getJson: h.getJson, deleteKey: h.deleteKey }));

import { ErrorBuffer, FLUSH_EVERY_MS, MAX_GROUPS_PER_FLUSH, NEW_GROUP_GAP_MS, OVERFLOW_ROUTE, PENDING_PREFIX, bufferError, pendingKey, type BufferedGroup } from "@/lib/admin/errorBuffer";
import { capNewGroups, cleanGroup, drainBufferedErrors, keyTime } from "@/lib/admin/errorDrain";
import { errorFingerprint } from "@/lib/errors";

const T0 = Date.parse("2026-12-19T10:07:00.000Z");

function group(over: Partial<BufferedGroup> = {}): BufferedGroup {
  const message = over.message ?? "TypeError: x is undefined";
  const source = over.source ?? "client";
  const route = over.route === undefined ? "/brands" : over.route;
  return {
    fingerprint: errorFingerprint(source, route, message),
    source,
    severity: "error",
    route,
    message,
    sample: null,
    count: 1,
    firstSeenAt: new Date(T0).toISOString(),
    lastSeenAt: new Date(T0).toISOString(),
    ...over,
  };
}

describe("ErrorBuffer", () => {
  it("groups by fingerprint (numbers normalized) and counts repeats", () => {
    const b = new ErrorBuffer();
    expect(b.add({ source: "client", message: "Failed to load chunk 123", route: "/brands" }, T0)).toBe(true);
    expect(b.add({ source: "client", message: "Failed to load chunk 456", route: "/brands" }, T0 + 1000)).toBe(false);
    expect(b.add({ source: "client", message: "Failed to load chunk 456", route: "/programs" }, T0 + 2000)).toBe(true);
    const groups = b.take(T0 + 3000);
    expect(groups).toHaveLength(2);
    const brands = groups.find((g) => g.route === "/brands")!;
    expect(brands.count).toBe(2);
    expect(brands.firstSeenAt).toBe(new Date(T0).toISOString());
    expect(brands.lastSeenAt).toBe(new Date(T0 + 1000).toISOString());
    expect(brands.fingerprint).toBe(errorFingerprint("client", "/brands", "Failed to load chunk 1"));
  });

  it("flushes the first error of an instance at once, then at most once per window", () => {
    const b = new ErrorBuffer();
    b.add({ source: "server", message: "boom" }, T0);
    expect(b.due(T0)).toBe(true);
    b.take(T0);
    for (let i = 1; i < 500; i++) b.add({ source: "server", message: "boom" }, T0 + i * 100);
    expect(b.due(T0 + 49_900)).toBe(false);
    expect(b.due(T0 + FLUSH_EVERY_MS)).toBe(true);
    expect(b.take(T0 + FLUSH_EVERY_MS)[0].count).toBe(499);
    expect(b.due(T0 + FLUSH_EVERY_MS + 1)).toBe(false); // nothing waiting
  });

  it("a new group goes out once NEW_GROUP_GAP_MS has passed, not only after the full window (instances can stop any time)", () => {
    const b = new ErrorBuffer();
    b.add({ source: "server", message: "first" }, T0);
    b.take(T0);
    // A different problem a little later: written at the gap, not held for five minutes.
    expect(b.add({ source: "server", message: "second problem" }, T0 + 10_000)).toBe(true);
    expect(b.due(T0 + 10_000)).toBe(false);
    expect(b.due(T0 + NEW_GROUP_GAP_MS)).toBe(true);
    b.take(T0 + NEW_GROUP_GAP_MS);
    // Repeats alone never shorten the window.
    for (let i = 1; i <= 100; i++) b.add({ source: "server", message: "second problem" }, T0 + NEW_GROUP_GAP_MS + i * 1000);
    expect(b.due(T0 + NEW_GROUP_GAP_MS + 2 * NEW_GROUP_GAP_MS)).toBe(false);
    expect(b.due(T0 + NEW_GROUP_GAP_MS + FLUSH_EVERY_MS)).toBe(true);
    expect(NEW_GROUP_GAP_MS).toBeLessThan(FLUSH_EVERY_MS);
  });

  it("caps distinct groups per window: the rest is counted in one overflow group per source", () => {
    const b = new ErrorBuffer(3);
    for (let i = 0; i < 10; i++) b.add({ source: "client", message: `random ${"abcdefghij"[i]}` }, T0);
    const groups = b.take(T0);
    expect(groups).toHaveLength(4);
    const overflow = groups.find((g) => g.route === OVERFLOW_ROUTE)!;
    expect(overflow.count).toBe(7);
    expect(overflow.severity).toBe("warn");
  });

  it("restore merges a failed write back with what arrived meanwhile", () => {
    const b = new ErrorBuffer();
    b.add({ source: "client", message: "a" }, T0);
    const taken = b.take(T0);
    b.add({ source: "client", message: "a" }, T0 + 10);
    b.restore(taken);
    const [g] = b.take(T0 + 20);
    expect(g.count).toBe(2);
    expect(g.firstSeenAt).toBe(new Date(T0).toISOString());
    expect(g.lastSeenAt).toBe(new Date(T0 + 10).toISOString());
  });

  it("keys are sortable and unique under the pending prefix, and carry their flush time", () => {
    const a = pendingKey(T0);
    const b = pendingKey(T0);
    expect(a.startsWith(`${PENDING_PREFIX}2026-12-19T10-07-00-000Z-`)).toBe(true);
    expect(a).not.toBe(b);
    expect(a).not.toMatch(/[:]/);
    expect(keyTime(a)).toBe(T0);
    expect(keyTime(`${PENDING_PREFIX}whatever.json`)).toBeNull();
  });
});

describe("bufferError never touches the database", () => {
  beforeEach(() => {
    h.db.mockReset();
    h.db.mockImplementation(() => {
      throw new Error("database touched");
    });
    h.putJson.mockReset();
    h.putJson.mockResolvedValue(undefined);
    delete (globalThis as { __pwErrorBuffer?: unknown }).__pwErrorBuffer;
  });

  it("a flood of reports costs one store write per window and no database call", async () => {
    for (let i = 0; i < 1000; i++) await bufferError({ source: "client", message: `bot ${i % 7 ? "x" : "y"}`, route: "/" }, T0 + i * 50);
    expect(h.putJson).toHaveBeenCalledTimes(1); // the first report, at once
    await bufferError({ source: "client", message: "bot x", route: "/" }, T0 + FLUSH_EVERY_MS + 1);
    expect(h.putJson).toHaveBeenCalledTimes(2);
    const [key, file] = h.putJson.mock.calls[1] as [string, { v: number; groups: BufferedGroup[] }];
    expect(key.startsWith(PENDING_PREFIX)).toBe(true);
    expect(file.v).toBe(1);
    expect(file.groups.reduce((n, g) => n + g.count, 0)).toBe(1000); // 999 waiting + the one that triggered the flush
    expect(h.db).not.toHaveBeenCalled();
  });

  it("random distinct messages cost at most one store write per NEW_GROUP_GAP_MS, still no database call", async () => {
    const span = 10 * 60_000;
    for (let i = 0; i < 1000; i++) await bufferError({ source: "client", message: `junk ${Math.random().toString(36).replace(/\d/g, "")}`, route: "/" }, T0 + i * (span / 1000));
    expect(h.putJson.mock.calls.length).toBeLessThanOrEqual(1 + span / NEW_GROUP_GAP_MS);
    for (const [, file] of h.putJson.mock.calls as [string, { groups: BufferedGroup[] }][]) expect(file.groups.length).toBeLessThanOrEqual(MAX_GROUPS_PER_FLUSH + 1);
    expect(h.db).not.toHaveBeenCalled();
  });

  it("keeps the groups when the store write fails and retries at the next due flush", async () => {
    h.putJson.mockRejectedValueOnce(new Error("store down"));
    await bufferError({ source: "server", message: "render failed", route: "/brands/[slug]" }, T0);
    await bufferError({ source: "server", message: "render failed", route: "/brands/[slug]" }, T0 + FLUSH_EVERY_MS);
    expect(h.putJson).toHaveBeenCalledTimes(2);
    const file = h.putJson.mock.calls[1][1] as { groups: BufferedGroup[] };
    expect(file.groups).toHaveLength(1);
    expect(file.groups[0].count).toBe(2);
  });
});

describe("folding buffered files into error_groups", () => {
  it("cleanGroup rejects malformed entries and clamps counts", () => {
    expect(cleanGroup(null)).toBeNull();
    expect(cleanGroup({ ...group(), source: "attacker" })).toBeNull();
    expect(cleanGroup({ ...group(), fingerprint: "../../x" })).toBeNull();
    expect(cleanGroup({ ...group(), lastSeenAt: "yesterday" })).toBeNull();
    expect(cleanGroup({ ...group(), count: 1e12 })?.count).toBe(1_000_000);
    expect(cleanGroup({ ...group(), message: "m".repeat(5000) })?.message).toHaveLength(1000);
  });

  it("admits a bounded number of new fingerprints; the rest spill into the source's overflow group", () => {
    const known = group({ message: "known" });
    const fresh = Array.from({ length: 10 }, (_, i) => group({ message: `new ${"abcdefghij"[i]}`, count: i + 1 }));
    const { keep, overflowed, newGroups } = capNewGroups([known, ...fresh], new Set([known.fingerprint]), 3);
    expect(newGroups).toBe(3);
    expect(overflowed).toBe(7);
    expect(keep.map((g) => g.message)).toEqual(expect.arrayContaining(["known", "new j", "new i", "new h"]));
    const overflow = keep.find((g) => g.route === OVERFLOW_ROUTE)!;
    expect(overflow.count).toBe(1 + 2 + 3 + 4 + 5 + 6 + 7);
    expect(keep).toHaveLength(5);
  });

  it("drain upserts the merged groups, then deletes the files it read (leaving unreadable ones)", async () => {
    const calls: { method: string; args: unknown[] }[] = [];
    const chain = (result: unknown): unknown =>
      new Proxy(function () {}, {
        get(_t, prop) {
          if (prop === "then") return (ok: (v: unknown) => unknown) => Promise.resolve(result).then(ok);
          return (...args: unknown[]) => {
            calls.push({ method: String(prop), args });
            return chain(result);
          };
        },
      });
    h.db.mockReset();
    h.db.mockImplementation(() => chain([]));
    const a = group({ message: "a", count: 3 });
    const b = group({ message: "a", count: 2, lastSeenAt: new Date(T0 + 60_000).toISOString() });
    h.listKeys.mockResolvedValue([`${PENDING_PREFIX}2.json`, `${PENDING_PREFIX}1.json`, `${PENDING_PREFIX}3.json`]);
    h.getJson.mockImplementation(async (key: string) => (key.endsWith("3.json") ? null : { v: 1, groups: key.endsWith("1.json") ? [a] : [b, { junk: true }] }));
    h.deleteKey.mockReset();
    h.deleteKey.mockResolvedValue(undefined);

    const stats = await drainBufferedErrors({ deadline: Date.now() + 30_000 });
    expect(stats).toMatchObject({ files: 2, groups: 1, newGroups: 1, overflowed: 0 });
    const values = calls.find((c) => c.method === "values")?.args[0] as { count: number; lastSeenAt: Date }[];
    expect(values).toHaveLength(1);
    expect(values[0].count).toBe(5);
    expect(values[0].lastSeenAt.toISOString()).toBe(new Date(T0 + 60_000).toISOString());
    expect(calls.some((c) => c.method === "onConflictDoUpdate")).toBe(true);
    expect(h.deleteKey.mock.calls.map((c) => c[0]).sort()).toEqual([`${PENDING_PREFIX}1.json`, `${PENDING_PREFIX}2.json`]);
  });

  it("two drains at once in one process fold each file once (no double count)", async () => {
    const inserted: { count: number }[][] = [];
    const chain = (): unknown =>
      new Proxy(function () {}, {
        get(_t, prop) {
          if (prop === "then") return (ok: (v: unknown) => unknown) => Promise.resolve([]).then(ok);
          return (...args: unknown[]) => {
            if (prop === "values") inserted.push(args[0] as { count: number }[]);
            return chain();
          };
        },
      });
    h.db.mockReset();
    h.db.mockImplementation(() => chain());
    const keys = Array.from({ length: 30 }, (_, i) => `${PENDING_PREFIX}${String(i).padStart(3, "0")}.json`);
    h.listKeys.mockReset();
    h.listKeys.mockResolvedValue(keys);
    h.getJson.mockReset();
    h.getJson.mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 2));
      return { v: 1, groups: [group({ message: "same", count: 1 })] };
    });
    h.deleteKey.mockReset();
    h.deleteKey.mockResolvedValue(undefined);

    const [a, b] = await Promise.all([drainBufferedErrors({ deadline: Date.now() + 30_000 }), drainBufferedErrors({ deadline: Date.now() + 30_000 })]);
    expect(a.files).toBe(30);
    expect(b).toEqual({ files: 0, groups: 0, newGroups: 0, overflowed: 0 }); // returned at once: the first one is on it
    expect(h.getJson).toHaveBeenCalledTimes(30);
    expect(inserted).toHaveLength(1);
    expect(inserted[0][0].count).toBe(30);
    expect(h.deleteKey).toHaveBeenCalledTimes(30);
    // Once it has finished, the next call drains again.
    h.listKeys.mockResolvedValue([]);
    await drainBufferedErrors({ deadline: Date.now() + 30_000 });
    expect(h.listKeys).toHaveBeenCalledTimes(2);
  });

  it("a drain stuck on a hung store call stops blocking after a few minutes", async () => {
    const g = globalThis as { __pwErrorDrain?: unknown };
    h.listKeys.mockReset();
    h.listKeys.mockResolvedValue([]);
    g.__pwErrorDrain = { since: Date.now() - 10_000, run: new Promise(() => {}) };
    await drainBufferedErrors({ deadline: Date.now() + 30_000 }); // returns at once, does not wait on the hung one
    expect(h.listKeys).not.toHaveBeenCalled();
    g.__pwErrorDrain = { since: Date.now() - 4 * 60_000, run: new Promise(() => {}) };
    await drainBufferedErrors({ deadline: Date.now() + 30_000 });
    expect(h.listKeys).toHaveBeenCalledTimes(1);
    expect(g.__pwErrorDrain).toBeNull();
  });

  it("MAX_GROUPS_PER_FLUSH keeps one window's file small", () => {
    expect(MAX_GROUPS_PER_FLUSH).toBeLessThanOrEqual(50);
  });
});
