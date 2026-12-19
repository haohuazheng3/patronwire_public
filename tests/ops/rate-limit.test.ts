import { beforeEach, describe, expect, it, vi } from "vitest";

/** The in-memory first gate: a request this instance already knows is over the limit never writes Neon. */

const h = vi.hoisted(() => ({ db: vi.fn(), upserts: 0 }));

vi.mock("@/lib/db", async () => ({ db: h.db, hasDatabase: () => true, schema: await vi.importActual("@/lib/db/schema") }));

import { memoryAllow, rateLimit } from "@/lib/rate-limit";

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
