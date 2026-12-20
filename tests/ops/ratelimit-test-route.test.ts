import { describe, expect, it, vi } from "vitest";

/** /api/ratelimit-test: the sixth call in a minute is a 429 with Retry-After, and nothing outside the process is touched. */

const h = vi.hoisted(() => {
  const touched: string[] = [];
  const forbidden = (what: string) => () => {
    touched.push(what);
    throw new Error(`${what} must not be used by the self-test endpoint`);
  };
  return { touched, forbidden };
});

vi.mock("@/lib/db", async () => ({ db: h.forbidden("database"), hasDatabase: h.forbidden("database"), schema: await vi.importActual("@/lib/db/schema") }));
vi.mock("@/lib/readmodel/store", () => ({
  getJson: h.forbidden("store"),
  putJson: h.forbidden("store"),
  putRaw: h.forbidden("store"),
  listKeys: h.forbidden("store"),
  deleteKey: h.forbidden("store"),
}));

import * as route from "@/app/api/ratelimit-test/route";

const call = (ip: string) => route.GET(new Request("https://patronwire.com/api/ratelimit-test", { headers: { "x-forwarded-for": ip } }));

describe("GET /api/ratelimit-test", () => {
  it("answers 200 five times, then 429 with Retry-After, never cached", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    try {
      for (let i = 0; i < 5; i++) {
        const res = call("203.0.113.9");
        expect(res.status, `call ${i + 1}`).toBe(200);
        expect(res.headers.get("cache-control")).toBe("no-store");
        const body = (await res.json()) as { ok: boolean; endpoint: string; limit: number; windowSeconds: number; detail: string };
        expect(body).toMatchObject({ ok: true, endpoint: "rate limit self-test", limit: 5, windowSeconds: 60 });
        expect(body.detail).toMatch(/self-test/i);
      }
      for (let i = 0; i < 3; i++) {
        const res = call("203.0.113.9");
        expect(res.status).toBe(429);
        expect(res.headers.get("cache-control")).toBe("no-store");
        const retry = Number(res.headers.get("retry-after"));
        expect(retry).toBeGreaterThanOrEqual(1);
        expect(retry).toBeLessThanOrEqual(60);
        const body = (await res.json()) as { error: string; endpoint: string; retryAfter: number; detail: string };
        expect(body.error).toBe("rate_limited");
        expect(body.endpoint).toBe("rate limit self-test");
        expect(body.retryAfter).toBe(retry);
        expect(body.detail).toMatch(/self-test/i);
      }
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(h.touched).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("counts each address separately", () => {
    for (let i = 0; i < 5; i++) expect(call("203.0.113.10").status).toBe(200);
    expect(call("203.0.113.10").status).toBe(429);
    expect(call("203.0.113.11").status).toBe(200);
  });

  it("is a route module with nothing but the handler and route config", () => {
    expect(Object.keys(route).sort()).toEqual(["GET", "dynamic", "runtime"]);
  });
});
