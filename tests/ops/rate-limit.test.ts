import { beforeEach, describe, expect, it, vi } from "vitest";

/** The in-memory first gate: a request this instance already knows is over the limit never writes Neon. */

const h = vi.hoisted(() => ({ db: vi.fn(), upserts: 0, bufferError: vi.fn<(e: { source: string; message: string; route?: string; sample?: unknown }) => Promise<void>>(async () => {}) }));

vi.mock("@/lib/db", async () => ({ db: h.db, hasDatabase: () => true, schema: await vi.importActual("@/lib/db/schema") }));
vi.mock("@/lib/admin/errorBuffer", () => ({ bufferError: h.bufferError }));

import { memoryAllow, memoryRetryAfterSec, rateLimit, rateLimitStrict } from "@/lib/rate-limit";

function fakeUpsert() {
  // insert().values().onConflictDoUpdate().returning() → the shared count (this instance is the only caller here).
  const chain = { values: () => chain, onConflictDoUpdate: () => chain, returning: async () => [{ count: ++h.upserts }] };
  return { insert: () => chain };
}

describe("rateLimit", () => {
  beforeEach(() => {
    h.upserts = 0;
    h.db.mockReset();
    h.db.mockImplementation(fakeUpsert);
  });

  it("refuses over-limit requests in memory, without a database write", async () => {
    const key = `contact:203.0.113.${Math.floor(Math.random() * 250)}`;
    const results: boolean[] = [];
    for (let i = 0; i < 50; i++) results.push(await rateLimit(key, 5, 3_600_000));
    expect(results.filter(Boolean)).toHaveLength(5);
    expect(results.slice(5).every((r) => r === false)).toBe(true);
    expect(h.db).toHaveBeenCalledTimes(5);
  });

  it("still lets the shared Postgres count refuse what this instance has not seen", async () => {
    h.db.mockImplementation(() => {
      const chain = { values: () => chain, onConflictDoUpdate: () => chain, returning: async () => [{ count: 99 }] };
      return { insert: () => chain };
    });
    expect(await rateLimit("admin-login:198.51.100.7", 10, 15 * 60_000)).toBe(false);
  });
});

describe("memoryAllow", () => {
  it("counts per key inside the window and resets after it", () => {
    const t = Date.parse("2026-12-19T10:00:00Z");
    expect(memoryAllow("k1", 2, 60_000, t)).toBe(true);
    expect(memoryAllow("k1", 2, 60_000, t + 1)).toBe(true);
    expect(memoryAllow("k1", 2, 60_000, t + 2)).toBe(false);
    expect(memoryAllow("k2", 2, 60_000, t + 2)).toBe(true);
    expect(memoryAllow("k1", 2, 60_000, t + 60_001)).toBe(true);
  });

  it("keeps different limits apart", () => {
    const t = Date.parse("2026-12-19T11:00:00Z");
    expect(memoryAllow("same", 1, 60_000, t)).toBe(true);
    expect(memoryAllow("same", 1, 60_000, t)).toBe(false);
    expect(memoryAllow("same", 5, 60_000, t)).toBe(true);
  });
});

describe("rateLimitStrict (anonymous routes): a limiter that cannot count refuses", () => {
  beforeEach(() => {
    h.upserts = 0;
    h.db.mockReset();
    h.db.mockImplementation(fakeUpsert);
    h.bufferError.mockClear();
  });

  it("ok while under the limit, limited once over it", async () => {
    const key = `remove:192.0.2.${Math.floor(Math.random() * 250)}`;
    expect(await rateLimitStrict(key, 2, 3_600_000)).toBe("ok");
    expect(await rateLimitStrict(key, 2, 3_600_000)).toBe("ok");
    expect(await rateLimitStrict(key, 2, 3_600_000)).toBe("limited");
    expect(h.bufferError).not.toHaveBeenCalled();
  });

  it("limited when the shared count says so, even if this instance has seen nothing", async () => {
    h.db.mockImplementation(() => {
      const chain = { values: () => chain, onConflictDoUpdate: () => chain, returning: async () => [{ count: 99 }] };
      return { insert: () => chain };
    });
    expect(await rateLimitStrict("contact:198.51.100.44", 5, 3_600_000)).toBe("limited");
  });

  it("unavailable — never ok, never a throw — when the database cannot count; reported through the buffered inbox", async () => {
    h.db.mockImplementation(() => {
      const chain = {
        values: () => chain,
        onConflictDoUpdate: () => chain,
        returning: async () => {
          throw new Error("connect ETIMEDOUT");
        },
      };
      return { insert: () => chain };
    });
    await expect(rateLimitStrict("contact:198.51.100.45", 5, 3_600_000)).resolves.toBe("unavailable");
    expect(h.bufferError).toHaveBeenCalledTimes(1);
    const reported = h.bufferError.mock.calls[0][0];
    expect(reported.source).toBe("server");
    expect(reported.message).toBe("rate limiter unavailable: connect ETIMEDOUT");
    // The limiter's name, not the caller's address.
    expect(reported.sample).toEqual({ limiter: "contact" });
    expect(JSON.stringify(reported)).not.toContain("198.51.100.45");
  });

  it("unavailable when the database client itself cannot be created", async () => {
    h.db.mockImplementation(() => {
      throw new Error("DATABASE_URL is not set");
    });
    await expect(rateLimitStrict("admin-login:198.51.100.46", 10, 900_000)).resolves.toBe("unavailable");
  });

  it("plain rateLimit still throws there: callers must choose, not get a silent yes", async () => {
    h.db.mockImplementation(() => {
      throw new Error("boom");
    });
    await expect(rateLimit("contact:198.51.100.47", 5, 3_600_000)).rejects.toThrow("boom");
  });
});

describe("memoryRetryAfterSec", () => {
  it("is the rest of the key's window in whole seconds, at least 1", () => {
    const t = Date.parse("2026-12-19T12:00:00Z");
    expect(memoryAllow("retry-k", 1, 61_000, t)).toBe(true);
    expect(memoryAllow("retry-k", 1, 61_000, t + 500)).toBe(false);
    expect(memoryRetryAfterSec("retry-k", 1, 61_000, t + 500)).toBe(61);
    expect(memoryRetryAfterSec("retry-k", 1, 61_000, t + 60_900)).toBe(1);
    expect(memoryRetryAfterSec("retry-k", 1, 61_000, t + 70_000)).toBe(1);
    expect(memoryRetryAfterSec("never-seen", 1, 61_000, t)).toBe(1);
    expect(memoryRetryAfterSec("never-seen", 7, 12_345, t)).toBe(1);
  });
});
