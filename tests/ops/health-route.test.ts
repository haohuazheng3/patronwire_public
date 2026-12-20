import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * /api/health end to end with a fake database and store: the shallow probe never queries, the deep probe turns red
 * (503) while an error group is open, and the Stripe mode is part of both.
 */

const h = vi.hoisted(() => ({ db: vi.fn(), queries: [] as string[], errorRows: [] as Record<string, unknown>[], heartbeat: null as unknown }));

vi.mock("@/lib/db", async () => ({ db: h.db, hasDatabase: () => true, schema: await vi.importActual("@/lib/db/schema") }));
vi.mock("@/lib/readmodel/store", () => ({ storeConfigured: () => false, getJson: async () => h.heartbeat }));

import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { REQUIRED_ENV } from "@/lib/admin/health";
import { GET } from "@/app/api/health/route";

const dialect = new PgDialect();
const CRON = "cron-secret-for-tests";

function get(path: string, bearer?: string) {
  return GET(new Request(`https://patronwire.com${path}`, { headers: bearer ? { authorization: `Bearer ${bearer}` } : {} }));
}

beforeEach(() => {
  h.queries.length = 0;
  h.errorRows = [];
  h.heartbeat = { hourly: { at: new Date(Date.now() - 20 * 60_000).toISOString(), ok: true, ms: 1000 } };
  h.db.mockReset();
  h.db.mockImplementation(() => ({
    execute: async (q: SQL) => {
      const text = dialect.sqlToQuery(q).sql;
      h.queries.push(text);
      return { rows: text.includes("error_groups") ? h.errorRows : [{ "?column?": 1 }] };
    },
  }));
  for (const n of REQUIRED_ENV) vi.stubEnv(n.split("|")[0], n.startsWith("STRIPE_ORG_API") ? "sk_org_live_0000" : "set");
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_0000");
  vi.stubEnv("CRON_SECRET", CRON);
  vi.stubEnv("VERCEL_ENV", "preview");
});
afterEach(() => vi.unstubAllEnvs());

describe("GET /api/health (shallow)", () => {
  it("never touches the database and reports the Stripe mode", async () => {
    const res = await get("/api/health");
    const body = (await res.json()) as { ok: boolean; mode: string; checks: Record<string, { ok: boolean; detail?: string }> };
    expect(res.status).toBe(200);
    expect(body.mode).toBe("shallow");
    expect(body.checks.stripe).toEqual({ ok: true, detail: "live" });
    expect(body.checks.errors).toBeUndefined();
    expect(h.db).not.toHaveBeenCalled();
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(JSON.stringify(body)).not.toContain("sk_org_live_0000");
  });

  it("a sandbox key is fine on a preview but fails production", async () => {
    vi.stubEnv("STRIPE_ORG_API", "sk_org_test_0000");
    expect(((await (await get("/api/health")).json()) as { checks: { stripe: unknown } }).checks.stripe).toEqual({ ok: true, detail: "test" });
    vi.stubEnv("VERCEL_ENV", "production");
    const res = await get("/api/health");
    const body = (await res.json()) as { ok: boolean; checks: { stripe: unknown } };
    expect(res.status).toBe(503);
    expect(body.ok).toBe(false);
    expect(body.checks.stripe).toEqual({ ok: false, detail: "test" });
    expect(h.db).not.toHaveBeenCalled();
  });

  it("the older key name alone still satisfies the required list", async () => {
    vi.stubEnv("STRIPE_ORG_API", "");
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_live_0000");
    const body = (await (await get("/api/health")).json()) as { checks: { config: { ok: boolean }; stripe: unknown } };
    expect(body.checks.config.ok).toBe(true);
    expect(body.checks.stripe).toEqual({ ok: true, detail: "live" });
  });
});

describe("GET /api/health?deep=1", () => {
  it("needs the cron bearer (or an admin session)", async () => {
    expect((await get("/api/health?deep=1")).status).toBe(401);
    expect((await get("/api/health?deep=1", "wrong")).status).toBe(401);
    expect(h.db).not.toHaveBeenCalled();
  });

  it("is green with no open errors", async () => {
    const res = await get("/api/health?deep=1", CRON);
    const body = (await res.json()) as { ok: boolean; checks: Record<string, { ok: boolean; detail?: string }> };
    expect(body.checks.errors).toEqual({ ok: true, detail: "0 open error groups" });
    expect(body.checks.database.ok).toBe(true);
    expect(res.status).toBe(200);
    expect(body.ok).toBe(true);
  });

  it("turns red (503) while an error-severity group is unresolved, naming how many and the latest", async () => {
    h.errorRows = [{ n: 3, source: "cron", route: "/api/cron/hourly", message: `publish: store PUT rm/v1/home.json: 503 ${"z".repeat(300)}` }];
    const res = await get("/api/health?deep=1", CRON);
    const body = (await res.json()) as { ok: boolean; checks: Record<string, { ok: boolean; warn?: boolean; detail?: string }> };
    expect(res.status).toBe(503);
    expect(body.ok).toBe(false);
    expect(body.checks.errors.ok).toBe(false);
    expect(body.checks.errors.detail).toMatch(/^3 open error groups; latest: \[cron\] \/api\/cron\/hourly: publish: store PUT/);
    expect(body.checks.errors.detail!.split("; latest: ")[1].length).toBeLessThanOrEqual(120);
    // Every other check still passes: the errors alone decide the verdict.
    for (const [name, c] of Object.entries(body.checks)) if (name !== "errors") expect(c.ok, name).toBe(true);
  });

  it("only counts unresolved groups of severity error or fatal", async () => {
    await get("/api/health?deep=1", CRON);
    const q = h.queries.find((t) => t.includes("error_groups"))!.replace(/\s+/g, " ");
    expect(q).toContain("resolved_at is null");
    expect(q).toContain("severity in ('error', 'fatal')");
    expect(q).toContain("order by last_seen_at desc");
  });
});
