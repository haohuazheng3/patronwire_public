import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDb, type FakeDb } from "./fakeDb";

/**
 * GET /api/me/export: who may export, what an export costs, and that a file is only counted once it exists.
 * The database is a recorder and the public snapshots are handed in; nothing is fetched.
 */

const h = vi.hoisted(() => ({
  db: vi.fn(),
  sessionUser: vi.fn(async (): Promise<{ id: string; email: string } | null> => null),
  getEntitlements: vi.fn(),
  consumeUsage: vi.fn(async (): Promise<boolean> => true),
  getUsage: vi.fn(async (): Promise<number> => 0),
  rateLimit: vi.fn(async (): Promise<boolean> => true),
  getBrandIndex: vi.fn(),
  getCategory: vi.fn(),
  getPrograms: vi.fn(),
  bufferError: vi.fn(async () => {}),
}));

vi.mock("@/lib/db", async () => ({ db: h.db, hasDatabase: () => true, schema: await vi.importActual("@/lib/db/schema") }));
vi.mock("@/lib/auth", () => ({ sessionUser: h.sessionUser, ensureUser: h.sessionUser, unauthorized: () => Response.json({ error: "unauthorized" }, { status: 401 }) }));
vi.mock("@/lib/entitlements", () => ({ getEntitlements: h.getEntitlements, consumeUsage: h.consumeUsage, getUsage: h.getUsage }));
vi.mock("@/lib/rate-limit", () => ({ rateLimit: h.rateLimit }));
vi.mock("@/lib/public/data", () => ({ getBrandIndex: h.getBrandIndex, getCategory: h.getCategory, getPrograms: h.getPrograms }));
vi.mock("@/lib/admin/errorBuffer", () => ({ bufferError: h.bufferError }));

import { GET } from "@/app/api/me/export/route";
import { CSV_BOM, EXPORT_COLUMNS } from "@/lib/alerts/exportCsv";
import { meterExport } from "@/lib/alerts/exportUsage";
import type { BrandCard } from "@/lib/readmodel/types";

const MEMBER = { id: "user_a", email: "a@example.com" };
const card = (slug: string, name: string): BrandCard => ({
  slug, name, domain: `${slug}.com`, logoUrl: null, categories: ["ai-tools"], momentum: "active", sponsorships30d: 1, sponsorships90d: 2, sponsorshipsAll: 3,
  creators90d: 2, platforms: ["podcast"], smallCreatorFriendly: false, hasOpenProgram: false, firstSeenAt: "2026-11-01T00:00:00.000Z", lastSeenAt: "2026-12-01T00:00:00.000Z",
}) as BrandCard;

let fake: FakeDb;
/** What the marker INSERT returns: a row the first time a list is exported on a day, nothing on a repeat. */
let markerIsNew = true;
let follows: { slug: string; name: string; domain: string }[] = [];

const get = (query: string) => GET(new Request(`https://patronwire.com/api/me/export?${query}`));
const onPlan = (plan: string) => h.getEntitlements.mockResolvedValue({ userId: MEMBER.id, plan });

beforeEach(() => {
  markerIsNew = true;
  follows = [{ slug: "acme", name: "Acme", domain: "acme.com" }];
  fake = fakeDb((call) => {
    if (call.op === "select" && call.table === "follows") return follows;
    if (call.op === "insert" && call.table === "rate_limits") return markerIsNew ? [{ key: "k" }] : [];
    return [];
  });
  for (const f of Object.values(h)) f.mockReset();
  h.db.mockImplementation(() => fake.db);
  h.sessionUser.mockResolvedValue(MEMBER);
  h.consumeUsage.mockResolvedValue(true);
  h.getUsage.mockResolvedValue(1);
  h.rateLimit.mockResolvedValue(true);
  h.getBrandIndex.mockResolvedValue({ meta: {}, brands: [card("acme", "Acme"), card("zeta", "Zeta")] });
  h.getCategory.mockResolvedValue({ meta: {}, slug: "ai-tools", brands: [card("acme", "Acme"), card("zeta", "Zeta")] });
  h.getPrograms.mockResolvedValue({ meta: {}, programs: [] });
  onPlan("pro");
});

describe("GET /api/me/export", () => {
  it("401 for a signed-out request, before any query", async () => {
    h.sessionUser.mockResolvedValue(null);
    const res = await get("list=following");
    expect(res.status).toBe(401);
    expect(h.db).not.toHaveBeenCalled();
    expect(h.getEntitlements).not.toHaveBeenCalled();
  });

  it("400 for a list it does not know, before any query", async () => {
    for (const q of ["", "list=all", "list=category", "list=category&category=nope"]) {
      const res = await get(q);
      expect(res.status).toBe(400);
    }
    expect(h.getEntitlements).not.toHaveBeenCalled();
  });

  it.each(["free", "scout"])("402 on %s (no exports on the plan): the limit shape, nothing read, nothing counted", async (plan) => {
    onPlan(plan);
    const res = await get("list=following");
    expect(res.status).toBe(402);
    expect(await res.json()).toEqual({ error: "limit", limit: 0, used: 0, plan, feature: "exports" });
    expect(h.consumeUsage).not.toHaveBeenCalled();
    expect(h.getBrandIndex).not.toHaveBeenCalled();
    expect(fake.calls).toHaveLength(0);
  });

  it("402 when the month's exports are used: the limit shape with the real numbers, and the marker taken back", async () => {
    h.consumeUsage.mockResolvedValue(false);
    h.getUsage.mockResolvedValue(10);
    const res = await get("list=following");
    expect(res.status).toBe(402);
    expect(await res.json()).toEqual({ error: "limit", limit: 10, used: 10, plan: "pro", feature: "exports" });
    expect(h.consumeUsage).toHaveBeenCalledWith(MEMBER.id, "exports", 10);
    expect(fake.of("delete", "rate_limits")).toHaveLength(1);
  });

  it("200: a CSV attachment with a BOM, counted once against the plan's limit", async () => {
    onPlan("studio");
    h.getUsage.mockResolvedValue(4);
    const res = await get("list=following");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="patronwire-following-\d{4}-\d{2}-\d{2}\.csv"$/);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("x-exports-used")).toBe("4");
    expect(res.headers.get("x-exports-limit")).toBe("50");
    // Response.text() drops a leading BOM when decoding: read the bytes.
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
    expect(text.startsWith(CSV_BOM)).toBe(true);
    const lines = text.slice(1).trimEnd().split("\r\n");
    expect(lines[0]).toBe(EXPORT_COLUMNS.map((c) => c.header).join(","));
    // Only the followed brand, not the whole index.
    expect(lines).toHaveLength(2);
    expect(lines[1].startsWith("Acme,acme.com,")).toBe(true);
    expect(h.consumeUsage).toHaveBeenCalledTimes(1);
    expect(h.consumeUsage).toHaveBeenCalledWith(MEMBER.id, "exports", 50);
  });

  it("a niche's directory comes from the public snapshot alone: no follows read", async () => {
    const res = await get("list=category&category=ai-tools");
    expect(res.status).toBe(200);
    expect(h.getCategory).toHaveBeenCalledWith("ai-tools");
    expect(fake.of("select", "follows")).toHaveLength(0);
    const lines = (await res.text()).trimEnd().split("\r\n");
    expect(lines).toHaveLength(3);
    expect(res.headers.get("content-disposition")).toContain("patronwire-ai-tools-");
  });

  it("the same list again on the same day is not counted a second time", async () => {
    markerIsNew = false;
    const res = await get("list=following");
    expect(res.status).toBe(200);
    expect(h.consumeUsage).not.toHaveBeenCalled();
  });

  it("503 and nothing counted when the public snapshot is missing", async () => {
    h.getBrandIndex.mockResolvedValue(null);
    const res = await get("list=following");
    expect(res.status).toBe(503);
    expect(h.consumeUsage).not.toHaveBeenCalled();
    expect(fake.of("insert", "rate_limits")).toHaveLength(0);
  });

  it("400 and nothing counted when there is nothing to export", async () => {
    follows = [];
    const res = await get("list=following");
    expect(res.status).toBe(400);
    expect(h.consumeUsage).not.toHaveBeenCalled();
    expect(h.getBrandIndex).not.toHaveBeenCalled();
  });

  it("429 past the hourly request limit, before any list is read", async () => {
    h.rateLimit.mockResolvedValue(false);
    const res = await get("list=following");
    expect(res.status).toBe(429);
    expect(fake.of("select", "follows")).toHaveLength(0);
    expect(h.consumeUsage).not.toHaveBeenCalled();
  });

  it("a failure is a 500 that costs nothing", async () => {
    h.getBrandIndex.mockRejectedValue(new Error("object store down"));
    const res = await get("list=following");
    expect(res.status).toBe(500);
    expect(h.consumeUsage).not.toHaveBeenCalled();
  });
});

describe("meterExport", () => {
  const at = new Date("2026-12-20T10:00:00.000Z");

  it("first download of a list on a day: marker written (expiring at the next UTC midnight), one export taken", async () => {
    h.getUsage.mockResolvedValue(3);
    const out = await meterExport("user_a", { list: "following" }, 10, at);
    expect(out).toEqual({ ok: true, used: 3 });
    const [marker] = fake.of("insert", "rate_limits");
    expect(marker.values).toEqual({ key: "exp:user_a:following:2026-12-20", count: 1, resetAt: new Date("2026-12-21T00:00:00.000Z") });
    expect(h.consumeUsage).toHaveBeenCalledWith("user_a", "exports", 10);
  });

  it("a repeat is free", async () => {
    markerIsNew = false;
    h.getUsage.mockResolvedValue(3);
    expect(await meterExport("user_a", { list: "following" }, 10, at)).toEqual({ ok: true, used: 3 });
    expect(h.consumeUsage).not.toHaveBeenCalled();
    expect(fake.of("delete", "rate_limits")).toHaveLength(0);
  });

  it("allowance spent: refused, and the marker removed so the list counts on the day it can be downloaded", async () => {
    h.consumeUsage.mockResolvedValue(false);
    h.getUsage.mockResolvedValue(10);
    expect(await meterExport("user_a", { list: "category", category: "ai-tools" }, 10, at)).toEqual({ ok: false, used: 10 });
    const [gone] = fake.of("delete", "rate_limits");
    expect(gone.where?.params).toContain("exp:user_a:category:ai-tools:2026-12-20");
  });
});
