import { describe, expect, it } from "vitest";
import worker, { MAX_PUT_BYTES, tokenOk, validKey, type BucketLike, type StoredObject, type StoredObjectBody } from "../../infra/workers/store/src/index";

const TOKEN = "t".repeat(48);

/** In-memory stand-in for an R2 bucket (the subset the worker uses). */
function memoryBucket(): BucketLike & { data: Map<string, { bytes: Uint8Array; type?: string; etag: string }> } {
  const data = new Map<string, { bytes: Uint8Array; type?: string; etag: string }>();
  let n = 0;
  const meta = (key: string): StoredObject | null => {
    const o = data.get(key);
    return o ? { key, size: o.bytes.byteLength, httpEtag: o.etag, uploaded: new Date(0), httpMetadata: { contentType: o.type } } : null;
  };
  return {
    data,
    async get(key, options) {
      const m = meta(key);
      if (!m) return null;
      const inm = options?.onlyIf?.get("if-none-match");
      if (inm && inm === m.httpEtag) return m; // precondition failed: metadata, no body
      const bytes = data.get(key)!.bytes;
      const body = new Response(bytes.slice()).body as ReadableStream;
      return { ...m, body } satisfies StoredObjectBody;
    },
    async head(key) {
      return meta(key);
    },
    async put(key, value, options) {
      const buf = value == null ? new Uint8Array() : value instanceof ArrayBuffer ? new Uint8Array(value) : new Uint8Array(await new Response(value).arrayBuffer());
      data.set(key, { bytes: buf, type: options?.httpMetadata?.contentType, etag: `"e${++n}"` });
      return meta(key);
    },
    async delete(key) {
      data.delete(key);
    },
    async list(options) {
      const keys = [...data.keys()].filter((k) => k.startsWith(options?.prefix ?? "")).sort();
      const start = options?.cursor ? Number(options.cursor) : 0;
      const limit = options?.limit ?? 1000;
      const page = keys.slice(start, start + limit);
      const truncated = start + limit < keys.length;
      return { objects: page.map((key) => ({ key })), truncated, cursor: truncated ? String(start + limit) : undefined };
    },
  };
}

function call(bucket: BucketLike, path: string, init: RequestInit & { auth?: string | null } = {}) {
  const headers = new Headers(init.headers);
  if (init.auth !== null) headers.set("authorization", init.auth ?? `Bearer ${TOKEN}`);
  return worker.fetch(new Request(`https://store.example${path}`, { ...init, headers }), { BUCKET: bucket, STORE_TOKEN: TOKEN });
}

describe("store worker auth", () => {
  it("rejects every request without the right bearer token, before touching R2", async () => {
    const b = memoryBucket();
    await b.put("rm/v1/home.json", new TextEncoder().encode("{}").buffer as ArrayBuffer);
    for (const auth of [null, "Bearer wrong", `Basic ${TOKEN}`, `Bearer ${TOKEN}x`]) {
      expect((await call(b, "/o/rm/v1/home.json", { auth })).status).toBe(401);
      expect((await call(b, "/list?prefix=rm/", { auth })).status).toBe(401);
      expect((await call(b, "/o/x.json", { method: "PUT", body: "{}", auth })).status).toBe(401);
    }
    expect(b.data.size).toBe(1);
  });

  it("fails closed when the secret is missing", async () => {
    const r = await worker.fetch(new Request("https://store.example/o/a", { headers: { authorization: "Bearer " } }), { BUCKET: memoryBucket(), STORE_TOKEN: "" });
    expect(r.status).toBe(500);
  });

  it("tokenOk is exact", () => {
    expect(tokenOk(`Bearer ${TOKEN}`, TOKEN)).toBe(true);
    expect(tokenOk(`Bearer ${TOKEN.slice(1)}`, TOKEN)).toBe(false);
    expect(tokenOk(null, TOKEN)).toBe(false);
    expect(tokenOk(`Bearer ${TOKEN}`, undefined)).toBe(false);
  });
});

describe("store worker objects (matches src/lib/readmodel/store.ts)", () => {
  it("PUT then GET returns the body, content-type and etag; 404 when missing", async () => {
    const b = memoryBucket();
    const put = await call(b, `/o/${encodeURI("rm/v1/brand/notion.json")}`, { method: "PUT", headers: { "content-type": "application/json; charset=utf-8" }, body: '{"a":1}' });
    expect(put.status).toBe(200);
    expect(await put.json()).toMatchObject({ ok: true, key: "rm/v1/brand/notion.json", size: 7 });

    const get = await call(b, "/o/rm/v1/brand/notion.json");
    expect(get.status).toBe(200);
    expect(get.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(get.headers.get("etag")).toBeTruthy();
    expect(await get.json()).toEqual({ a: 1 });

    expect((await call(b, "/o/rm/v1/brand/missing.json")).status).toBe(404);
  });

  it("If-None-Match → 304; HEAD has headers and no body", async () => {
    const b = memoryBucket();
    await call(b, "/o/k.json", { method: "PUT", body: "{}" });
    const etag = (await call(b, "/o/k.json")).headers.get("etag")!;
    expect((await call(b, "/o/k.json", { headers: { "if-none-match": etag } })).status).toBe(304);
    const head = await call(b, "/o/k.json", { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe("2");
  });

  it("keys with spaces/unicode round-trip; unsafe keys are refused", async () => {
    const b = memoryBucket();
    const key = "snap/Café Notion.json";
    expect((await call(b, `/o/${encodeURI(key)}`, { method: "PUT", body: "1" })).status).toBe(200);
    expect(b.data.has(key)).toBe(true);
    for (const bad of ["/o/", "/o/a%2F..%2Fb", "/o/..%2Fx", "/o/a//b", "/o/a/", "/o/%E0%A4%A"]) {
      expect((await call(b, bad)).status, bad).toBe(400);
    }
    expect(validKey("rm/v1/home.json")).toBe(true);
    expect(validKey("../x")).toBe(false);
    expect(validKey("a".repeat(1025))).toBe(false);
  });

  it("refuses bodies over 25 MB", async () => {
    const r = await call(memoryBucket(), "/o/big.bin", { method: "PUT", headers: { "content-length": String(MAX_PUT_BYTES + 1) }, body: "x" });
    expect(r.status).toBe(413);
  });

  it("DELETE removes; deleting a missing key is fine", async () => {
    const b = memoryBucket();
    await call(b, "/o/a.json", { method: "PUT", body: "{}" });
    expect((await call(b, "/o/a.json", { method: "DELETE" })).status).toBe(200);
    expect(b.data.size).toBe(0);
    expect((await call(b, "/o/a.json", { method: "DELETE" })).status).toBe(200);
  });

  it("GET /list pages with a cursor until it is null", async () => {
    const b = memoryBucket();
    for (let i = 0; i < 5; i++) await call(b, `/o/rm/v1/p${i}.json`, { method: "PUT", body: "{}" });
    await call(b, "/o/ops/heartbeat.json", { method: "PUT", body: "{}" });
    const seen: string[] = [];
    let cursor: string | null = "";
    do {
      const r = await call(b, `/list?prefix=${encodeURIComponent("rm/")}&limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
      expect(r.status).toBe(200);
      const j = (await r.json()) as { keys: string[]; cursor: string | null };
      seen.push(...j.keys);
      cursor = j.cursor;
    } while (cursor);
    expect(seen).toEqual(["rm/v1/p0.json", "rm/v1/p1.json", "rm/v1/p2.json", "rm/v1/p3.json", "rm/v1/p4.json"]);
  });

  it("unknown routes and methods", async () => {
    const b = memoryBucket();
    expect((await call(b, "/")).status).toBe(404);
    expect((await call(b, "/o/a", { method: "POST", body: "x" })).status).toBe(405);
  });
});
