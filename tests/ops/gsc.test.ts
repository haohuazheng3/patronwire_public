import { describe, expect, it, vi } from "vitest";
import { createVerify, generateKeyPairSync } from "node:crypto";

const h = vi.hoisted(() => ({ db: vi.fn() }));

vi.mock("@/lib/db", async () => ({ db: h.db, hasDatabase: () => true, schema: await vi.importActual("@/lib/db/schema") }));

import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { gscDaily } from "@/lib/db/schema";
import {
  DAYS_TO_PULL,
  GOOGLE_TOKEN_URL,
  GSC_SCOPE,
  KEEP_DAYS,
  ROWS_PER_DAY,
  gscProperty,
  parseServiceAccount,
  pullGscDaily,
  signedAssertion,
  toDailyRows,
  type GscDailyRow,
  type GscDeps,
} from "@/lib/seo/gsc";

/** A throwaway key pair generated for this run: nothing here is a real credential. */
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048, publicKeyEncoding: { type: "spki", format: "pem" }, privateKeyEncoding: { type: "pkcs8", format: "pem" } });
const CLIENT_EMAIL = "gsc-reader@example-project.iam.gserviceaccount.com";
const KEY_B64 = Buffer.from(JSON.stringify({ type: "service_account", client_email: CLIENT_EMAIL, private_key: privateKey, token_uri: "https://attacker.example/token" })).toString("base64");

const NOW = new Date("2026-12-20T06:07:00Z");
const QUERY_URL = "https://www.googleapis.com/webmasters/v3/sites/sc-domain%3Apatronwire.com/searchAnalytics/query";

interface Call {
  url: string;
  init: RequestInit;
  body: Record<string, unknown> | URLSearchParams;
}

interface Setup {
  b64: string;
  dates: string[];
  byDate: Record<string, unknown[]>;
  apiStatus: number;
  apiBody: unknown;
  tokenStatus: number;
  tokenBody: unknown;
}

function world(over: Partial<Setup> = {}) {
  const w = {
    calls: [] as Call[],
    upserts: [] as GscDailyRow[][],
    pruned: [] as string[],
    hasDb: true,
    deps: {} as GscDeps,
  };
  const dates = over.dates ?? ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17"];
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  w.deps = {
    serviceAccountB64: () => over.b64 ?? KEY_B64,
    siteUrl: () => "https://patronwire.com",
    hasDatabase: () => w.hasDb,
    async fetch(url, init) {
      const isToken = url === GOOGLE_TOKEN_URL;
      const body = isToken ? new URLSearchParams(String(init.body)) : (JSON.parse(String(init.body)) as Record<string, unknown>);
      w.calls.push({ url, init, body });
      if (isToken) return json(over.tokenBody ?? { access_token: "ya29.test-token", expires_in: 3599, token_type: "Bearer" }, over.tokenStatus ?? 200);
      if (over.apiStatus && over.apiStatus !== 200) return json(over.apiBody ?? { error: { code: over.apiStatus, message: "nope" } }, over.apiStatus);
      const q = body as { dimensions: string[]; startDate: string };
      if (q.dimensions[0] === "date") return json({ rows: dates.map((d) => ({ keys: [d], clicks: 1, impressions: 10, ctr: 0.1, position: 5 })) });
      return json({ rows: over.byDate?.[q.startDate] ?? [] });
    },
    upsert: async (rows) => {
      w.upserts.push(rows);
    },
    prune: async (before) => {
      w.pruned.push(before);
    },
  };
  return w;
}

const far = () => Date.now() + 120_000;

describe("pullGscDaily — not configured", () => {
  it("skips, without a single request, when the service account variable is missing", async () => {
    for (const b64 of ["", "   ", "[SENSITIVE]"]) {
      const w = world({ b64 });
      expect(await pullGscDaily({ deadline: far(), now: NOW }, w.deps)).toEqual({ skipped: "not configured" });
      expect(w.calls).toHaveLength(0);
      expect(w.upserts).toHaveLength(0);
    }
  });

  it("a value that is set but is not a key file is an error, not a silent skip", async () => {
    for (const b64 of ["not-base64-json", Buffer.from(JSON.stringify({ client_email: CLIENT_EMAIL })).toString("base64"), Buffer.from("[]").toString("base64")]) {
      const w = world({ b64 });
      await expect(pullGscDaily({ deadline: far(), now: NOW }, w.deps)).rejects.toThrow("GOOGLE_SERVICE_ACCOUNT_B64 is set but is not a base64 service-account key file");
      expect(w.calls).toHaveLength(0);
    }
  });

  it("skips without a database or without enough time", async () => {
    const w = world();
    w.hasDb = false;
    expect(await pullGscDaily({ deadline: far(), now: NOW }, w.deps)).toEqual({ skipped: "no database" });
    w.hasDb = true;
    expect(await pullGscDaily({ deadline: Date.now() + 10_000, now: NOW }, w.deps)).toEqual({ skipped: "no time" });
    expect(w.calls).toHaveLength(0);
  });
});

describe("pullGscDaily — no access", () => {
  it("a 403 from Search Console (the account is not a user of the property yet) is a skip, and nothing is written", async () => {
    const w = world({ apiStatus: 403, apiBody: { error: { code: 403, message: "User does not have sufficient permission for site 'sc-domain:patronwire.com'." } } });
    const quiet = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(await pullGscDaily({ deadline: far(), now: NOW }, w.deps)).toEqual({ skipped: "no access" });
    } finally {
      quiet.mockRestore();
    }
    expect(w.calls.map((c) => c.url)).toEqual([GOOGLE_TOKEN_URL, QUERY_URL]);
    expect(w.upserts).toHaveLength(0);
    expect(w.pruned).toHaveLength(0);
  });

  it("Google refusing the key itself, or the API failing, is an error", async () => {
    const badKey = world({ tokenStatus: 400, tokenBody: { error: "invalid_grant", error_description: "Invalid JWT Signature." } });
    await expect(pullGscDaily({ deadline: far(), now: NOW }, badKey.deps)).rejects.toThrow("oauth2.googleapis.com answered 400: invalid_grant: Invalid JWT Signature.");
    const tokenForbidden = world({ tokenStatus: 403, tokenBody: { error: "access_denied" } });
    await expect(pullGscDaily({ deadline: far(), now: NOW }, tokenForbidden.deps)).rejects.toThrow("oauth2.googleapis.com answered 403");
    const down = world({ apiStatus: 500 });
    await expect(pullGscDaily({ deadline: far(), now: NOW }, down.deps)).rejects.toThrow("www.googleapis.com answered 500: nope");
    const noToken = world({ tokenBody: {} });
    await expect(pullGscDaily({ deadline: far(), now: NOW }, noToken.deps)).rejects.toThrow("without an access token");
  });
});

describe("pullGscDaily — a normal pull", () => {
  const byDate = {
    "2026-12-17": [
      { keys: ["podcast sponsors list", "https://patronwire.com/podcast-sponsors"], clicks: 12, impressions: 340, ctr: 0.03529, position: 7.4 },
      { keys: ["who sponsors newsletters", "https://patronwire.com/newsletter-sponsors"], clicks: 3, impressions: 95, ctr: 0.03158, position: 11.2 },
    ],
    "2026-12-16": [{ keys: ["brand creator programs", "https://patronwire.com/programs"], clicks: 0, impressions: 18, ctr: 0, position: 23.6 }],
    "2026-12-15": [],
    "2026-12-14": [{ keys: ["never pulled", "https://patronwire.com/"], clicks: 1, impressions: 1, ctr: 1, position: 1 }],
  };

  it("signs an RS256 assertion for the read-only scope and exchanges it at Google's token endpoint", async () => {
    const w = world({ byDate });
    await pullGscDaily({ deadline: far(), now: NOW }, w.deps);
    const token = w.calls[0];
    // The endpoint is fixed: a token_uri inside the key file is not followed.
    expect(token.url).toBe("https://oauth2.googleapis.com/token");
    expect(token.init.method).toBe("POST");
    expect((token.init.headers as Record<string, string>)["content-type"]).toBe("application/x-www-form-urlencoded");
    expect(token.init.signal).toBeInstanceOf(AbortSignal);
    const form = token.body as URLSearchParams;
    expect(form.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:jwt-bearer");
    const [head, claims, signature] = form.get("assertion")!.split(".");
    expect(JSON.parse(Buffer.from(head, "base64url").toString())).toEqual({ alg: "RS256", typ: "JWT" });
    const iat = Math.floor(NOW.getTime() / 1000);
    expect(JSON.parse(Buffer.from(claims, "base64url").toString())).toEqual({
      iss: CLIENT_EMAIL,
      scope: "https://www.googleapis.com/auth/webmasters.readonly",
      aud: "https://oauth2.googleapis.com/token",
      iat,
      exp: iat + 600,
    });
    expect(createVerify("RSA-SHA256").update(`${head}.${claims}`).verify(publicKey, Buffer.from(signature, "base64url"))).toBe(true);
    // The private key itself never leaves the process.
    expect(JSON.stringify(w.calls.map((c) => [c.url, String(c.init.body)]))).not.toContain("PRIVATE KEY");
  });

  it("asks which dates have data, then pulls the newest three by query and page", async () => {
    const w = world({ byDate });
    const result = await pullGscDaily({ deadline: far(), now: NOW }, w.deps);
    expect(result).toEqual({ days: 3, rows: 3 });
    expect(DAYS_TO_PULL).toBe(3);

    const api = w.calls.slice(1);
    expect(api.every((c) => c.url === QUERY_URL)).toBe(true);
    expect(api.every((c) => (c.init.headers as Record<string, string>).authorization === "Bearer ya29.test-token")).toBe(true);
    expect(api.every((c) => c.init.signal instanceof AbortSignal)).toBe(true);
    expect(api[0].body).toEqual({ startDate: "2026-12-10", endDate: "2026-12-20", dimensions: ["date"], rowLimit: 15 });
    expect(api.slice(1).map((c) => c.body)).toEqual([
      { startDate: "2026-12-17", endDate: "2026-12-17", dimensions: ["query", "page"], rowLimit: ROWS_PER_DAY },
      { startDate: "2026-12-16", endDate: "2026-12-16", dimensions: ["query", "page"], rowLimit: ROWS_PER_DAY },
      { startDate: "2026-12-15", endDate: "2026-12-15", dimensions: ["query", "page"], rowLimit: ROWS_PER_DAY },
    ]);
  });

  it("maps API rows onto gsc_daily (date, query, page, clicks, impressions, ctr, position)", async () => {
    const w = world({ byDate });
    await pullGscDaily({ deadline: far(), now: NOW }, w.deps);
    // One upsert per date that had rows; the empty date writes nothing.
    expect(w.upserts).toEqual([
      [
        { date: "2026-12-17", query: "podcast sponsors list", page: "https://patronwire.com/podcast-sponsors", clicks: 12, impressions: 340, ctr: 0.03529, position: 7.4 },
        { date: "2026-12-17", query: "who sponsors newsletters", page: "https://patronwire.com/newsletter-sponsors", clicks: 3, impressions: 95, ctr: 0.03158, position: 11.2 },
      ],
      [{ date: "2026-12-16", query: "brand creator programs", page: "https://patronwire.com/programs", clicks: 0, impressions: 18, ctr: 0, position: 23.6 }],
    ]);
    expect(w.upserts.flat().some((r) => r.query === "never pulled")).toBe(false);
  });

  it("deletes rows older than the retention window afterwards", async () => {
    const w = world({ byDate });
    await pullGscDaily({ deadline: far(), now: NOW }, w.deps);
    expect(w.pruned).toEqual([new Date(NOW.getTime() - KEEP_DAYS * 86_400_000).toISOString().slice(0, 10)]);
  });

  it("no published dates yet (a new property): nothing pulled, nothing wrong", async () => {
    const w = world({ dates: [] });
    expect(await pullGscDaily({ deadline: far(), now: NOW }, w.deps)).toEqual({ days: 0, rows: 0 });
    expect(w.calls).toHaveLength(2);
    expect(w.upserts).toHaveLength(0);
  });

  it("stops between dates when the deadline gets close and reports what it finished", async () => {
    const w = world({ byDate });
    const deadline = { at: far() };
    const upsert = w.deps.upsert;
    w.deps.upsert = async (rows) => {
      await upsert(rows);
      deadline.at = Date.now() + 5_000; // less than one request's timeout left
    };
    const result = await pullGscDaily(
      {
        get deadline() {
          return deadline.at;
        },
        now: NOW,
      },
      w.deps,
    );
    expect(result).toEqual({ days: 1, rows: 2 });
    expect(w.calls).toHaveLength(3);
  });

  it("a failed write is an error", async () => {
    const w = world({ byDate });
    w.deps.upsert = async () => {
      throw new Error("canceling statement due to statement timeout");
    };
    await expect(pullGscDaily({ deadline: far(), now: NOW }, w.deps)).rejects.toThrow("statement timeout");
  });
});

describe("helpers", () => {
  it("the property is the domain property of the site", () => {
    expect(gscProperty("https://patronwire.com")).toBe("sc-domain:patronwire.com");
    expect(gscProperty("https://www.patronwire.com/")).toBe("sc-domain:patronwire.com");
    expect(GSC_SCOPE).toBe("https://www.googleapis.com/auth/webmasters.readonly");
  });

  it("parseServiceAccount reads only what signing needs", () => {
    expect(parseServiceAccount(KEY_B64)).toEqual({ client_email: CLIENT_EMAIL, private_key: privateKey });
    expect(parseServiceAccount(`  ${KEY_B64}\n`)).not.toBeNull();
    expect(parseServiceAccount("")).toBeNull();
    expect(parseServiceAccount(Buffer.from(JSON.stringify({ client_email: CLIENT_EMAIL, private_key: "not a key" })).toString("base64"))).toBeNull();
  });

  it("signedAssertion is three base64url parts that verify against the public key", () => {
    const jwt = signedAssertion({ client_email: CLIENT_EMAIL, private_key: privateKey }, 1_800_000_000);
    const parts = jwt.split(".");
    expect(parts).toHaveLength(3);
    expect(jwt).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(createVerify("RSA-SHA256").update(`${parts[0]}.${parts[1]}`).verify(publicKey, Buffer.from(parts[2], "base64url"))).toBe(true);
  });

  it("toDailyRows drops malformed rows, rounds counts, and keeps one row per (query, page)", () => {
    const long = "q".repeat(600);
    const rows = toDailyRows("2026-12-17", [
      { keys: ["a", "https://patronwire.com/a"], clicks: 2.0, impressions: 9.6, ctr: 0.2, position: 3.25 },
      { keys: ["a", "https://patronwire.com/a"], clicks: 1, impressions: 1, ctr: 1, position: 1 },
      { keys: ["only a query"], clicks: 1 },
      { keys: ["", "https://patronwire.com/b"] },
      {},
      { keys: [long, "https://patronwire.com/c"], clicks: Number.NaN, impressions: undefined, ctr: undefined, position: undefined },
    ]);
    expect(rows).toEqual([
      { date: "2026-12-17", query: "a", page: "https://patronwire.com/a", clicks: 2, impressions: 10, ctr: 0.2, position: 3.25 },
      { date: "2026-12-17", query: "q".repeat(500), page: "https://patronwire.com/c", clicks: 0, impressions: 0, ctr: 0, position: 0 },
    ]);
  });
});

describe("with the real dependencies (environment, global fetch, database client)", () => {
  it("reads GOOGLE_SERVICE_ACCOUNT_B64, and upserts on the (date, query, page) key so a re-pull overwrites", async () => {
    const calls: { method: string; args: unknown[] }[] = [];
    const executed: string[] = [];
    const dialect = new PgDialect();
    const chain = (): unknown =>
      new Proxy(function () {}, {
        get(_t, prop) {
          if (prop === "then") return (ok: (v: unknown) => unknown) => Promise.resolve([]).then(ok);
          return (...args: unknown[]) => {
            calls.push({ method: String(prop), args });
            return chain();
          };
        },
      });
    h.db.mockImplementation(() => ({
      insert: (table: unknown) => {
        calls.push({ method: "insert", args: [table] });
        return chain();
      },
      execute: async (q: SQL) => {
        executed.push(dialect.sqlToQuery(q).sql.replace(/\s+/g, " ").trim());
        return { rows: [] };
      },
    }));
    const requested: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        requested.push(url);
        const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
        if (url === GOOGLE_TOKEN_URL) return json({ access_token: "ya29.test-token" });
        const q = JSON.parse(String(init.body)) as { dimensions: string[] };
        if (q.dimensions[0] === "date") return json({ rows: [{ keys: ["2026-12-17"] }] });
        return json({ rows: [{ keys: ["podcast sponsors", "https://patronwire.com/podcast-sponsors"], clicks: 4, impressions: 80, ctr: 0.05, position: 9.1 }] });
      }),
    );
    vi.stubEnv("GOOGLE_SERVICE_ACCOUNT_B64", KEY_B64);
    try {
      expect(await pullGscDaily({ deadline: far(), now: NOW })).toEqual({ days: 1, rows: 1 });
    } finally {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
      h.db.mockReset();
    }
    expect(requested).toEqual([GOOGLE_TOKEN_URL, QUERY_URL, QUERY_URL]);
    expect(calls.find((c) => c.method === "insert")!.args[0]).toBe(gscDaily);
    expect(calls.find((c) => c.method === "values")!.args[0]).toEqual([
      { date: "2026-12-17", query: "podcast sponsors", page: "https://patronwire.com/podcast-sponsors", clicks: 4, impressions: 80, ctr: 0.05, position: 9.1 },
    ]);
    const conflict = calls.find((c) => c.method === "onConflictDoUpdate")!.args[0] as { target: unknown[]; set: Record<string, unknown> };
    expect(conflict.target).toEqual([gscDaily.date, gscDaily.query, gscDaily.page]);
    expect(Object.keys(conflict.set).sort()).toEqual(["clicks", "ctr", "impressions", "position"]);
    // Retention is one bounded delete.
    expect(executed).toHaveLength(1);
    expect(executed[0]).toMatch(/^delete from gsc_daily where ctid in \(select ctid from gsc_daily where date < \$1::date limit 20000\)$/);
  });

  it("without the variable nothing is requested at all", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    vi.stubEnv("GOOGLE_SERVICE_ACCOUNT_B64", "");
    try {
      expect(await pullGscDaily({ deadline: far(), now: NOW })).toEqual({ skipped: "not configured" });
    } finally {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(h.db).not.toHaveBeenCalled();
  });
});
