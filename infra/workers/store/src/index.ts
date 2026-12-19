/**
 * PatronWire object store gateway (patronwire-store): the R2 bucket "patronwire" behind one bearer token.
 * The site's client is src/lib/readmodel/store.ts; the public read model (rm/v1/*.json), the cycle heartbeat
 * (ops/heartbeat.json) and other blobs live here, so public pages never need the database.
 *
 *   GET    /o/<key>                     → the object (streamed), content-type + etag; 404 when missing.
 *                                         If-None-Match → 304. HEAD works the same without a body.
 *   PUT    /o/<key>                     → store the body (max 25 MB), content-type kept → {ok, key, etag, size}
 *   DELETE /o/<key>                     → {ok}
 *   GET    /list?prefix=&cursor=&limit= → {keys, cursor} (cursor null on the last page; limit ≤ 1000)
 *
 * Every request needs `Authorization: Bearer <STORE_TOKEN>` (a worker secret), compared in constant time. There is no
 * public access: anything else is 401 before R2 is touched, so a stranger costs one request and no R2 operation.
 * Written for the Workers Free plan (10 ms CPU): bodies stream straight through, nothing is parsed or buffered except
 * a PUT without Content-Length.
 *
 * Types are declared locally (structural subsets of R2Bucket / R2Object) so the same file type-checks in the worker
 * project and in the site's test run (tests/ops/store-worker.test.ts drives it with an in-memory bucket).
 */

export interface StoredObject {
  key: string;
  size: number;
  httpEtag: string;
  uploaded: Date;
  httpMetadata?: { contentType?: string };
}

export interface StoredObjectBody extends StoredObject {
  body: ReadableStream;
}

export interface BucketLike {
  get(key: string, options?: { onlyIf?: Headers }): Promise<StoredObjectBody | StoredObject | null>;
  head(key: string): Promise<StoredObject | null>;
  put(key: string, value: ReadableStream | ArrayBuffer | null, options?: { httpMetadata?: { contentType?: string } }): Promise<StoredObject | null>;
  delete(key: string): Promise<void>;
  list(options?: { prefix?: string; cursor?: string; limit?: number }): Promise<{ objects: { key: string }[]; truncated: boolean; cursor?: string }>;
}

export interface Env {
  BUCKET: BucketLike;
  STORE_TOKEN: string;
}

export const MAX_PUT_BYTES = 25 * 1024 * 1024;
const MAX_KEY_BYTES = 1024;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
}

/** Constant-time over the token's length (the length itself is not secret: tokens are generated at a fixed size). */
export function tokenOk(header: string | null, secret: string | undefined): boolean {
  if (!secret) return false;
  const h = header ?? "";
  const t = h.startsWith("Bearer ") ? h.slice(7).trim() : "";
  if (t.length !== secret.length) return false;
  let d = 0;
  for (let i = 0; i < t.length; i++) d |= t.charCodeAt(i) ^ secret.charCodeAt(i);
  return d === 0;
}

/** Object keys: 1–1024 bytes, relative, no "." / ".." / empty segments, no control characters. */
export function validKey(key: string): boolean {
  if (!key || key.startsWith("/") || key.endsWith("/")) return false;
  if (new TextEncoder().encode(key).length > MAX_KEY_BYTES) return false;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(key)) return false;
  return key.split("/").every((seg) => seg !== "" && seg !== "." && seg !== "..");
}

function keyFrom(pathname: string): string | null {
  try {
    const k = decodeURIComponent(pathname.slice(3)); // after "/o/"
    return validKey(k) ? k : null;
  } catch {
    return null;
  }
}

function objectHeaders(o: StoredObject): Headers {
  const h = new Headers();
  h.set("content-type", o.httpMetadata?.contentType || "application/octet-stream");
  h.set("etag", o.httpEtag);
  h.set("last-modified", o.uploaded.toUTCString());
  h.set("cache-control", "private, no-store");
  return h;
}

async function getObject(req: Request, env: Env, key: string): Promise<Response> {
  if (req.method === "HEAD") {
    const o = await env.BUCKET.head(key);
    if (!o) return new Response(null, { status: 404 });
    const h = objectHeaders(o);
    h.set("content-length", String(o.size));
    return new Response(null, { status: 200, headers: h });
  }
  const conditional = req.headers.has("if-none-match");
  const o = await env.BUCKET.get(key, conditional ? { onlyIf: req.headers } : undefined);
  if (!o) return json({ error: "not_found" }, 404);
  const h = objectHeaders(o);
  // R2 answers a failed precondition with the object's metadata and no body.
  if (!("body" in o) || !o.body) return new Response(null, { status: 304, headers: h });
  h.set("content-length", String(o.size));
  return new Response(o.body, { status: 200, headers: h });
}

async function putObject(req: Request, env: Env, key: string): Promise<Response> {
  const declared = req.headers.get("content-length");
  const contentType = req.headers.get("content-type") || "application/octet-stream";
  let value: ReadableStream | ArrayBuffer | null;
  if (declared != null) {
    const n = Number(declared);
    if (!Number.isFinite(n) || n < 0) return json({ error: "bad_length" }, 400);
    if (n > MAX_PUT_BYTES) return json({ error: "too_large", max: MAX_PUT_BYTES }, 413);
    // A request body with a declared length is a known-length stream: R2 takes it without buffering.
    value = n === 0 ? new ArrayBuffer(0) : req.body;
  } else {
    const buf = await req.arrayBuffer();
    if (buf.byteLength > MAX_PUT_BYTES) return json({ error: "too_large", max: MAX_PUT_BYTES }, 413);
    value = buf;
  }
  const o = await env.BUCKET.put(key, value, { httpMetadata: { contentType } });
  return json({ ok: true, key, etag: o?.httpEtag ?? null, size: o?.size ?? null });
}

async function listKeys(url: URL, env: Env): Promise<Response> {
  const prefix = url.searchParams.get("prefix") ?? "";
  const cursor = url.searchParams.get("cursor") || undefined;
  const limitRaw = Number(url.searchParams.get("limit") ?? 1000);
  const limit = Number.isInteger(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 1000) : 1000;
  if (prefix.length > MAX_KEY_BYTES) return json({ error: "bad_prefix" }, 400);
  const r = await env.BUCKET.list({ prefix, cursor, limit });
  return json({ keys: r.objects.map((o) => o.key), cursor: r.truncated ? (r.cursor ?? null) : null });
}

export async function handle(req: Request, env: Env): Promise<Response> {
  if (!env.STORE_TOKEN) return json({ error: "not_configured" }, 500); // never fall open
  if (!tokenOk(req.headers.get("authorization"), env.STORE_TOKEN)) return json({ error: "unauthorized" }, 401);
  const url = new URL(req.url);
  if (url.pathname.startsWith("/o/")) {
    const key = keyFrom(url.pathname);
    if (!key) return json({ error: "bad_key" }, 400);
    switch (req.method) {
      case "GET":
      case "HEAD":
        return getObject(req, env, key);
      case "PUT":
        return putObject(req, env, key);
      case "DELETE":
        await env.BUCKET.delete(key);
        return json({ ok: true });
      default:
        return json({ error: "method_not_allowed" }, 405);
    }
  }
  if (url.pathname === "/list" && req.method === "GET") return listKeys(url, env);
  return json({ error: "not_found" }, 404);
}

const worker = {
  async fetch(req: Request, env: Env): Promise<Response> {
    try {
      return await handle(req, env);
    } catch (e) {
      console.error("store worker error", e instanceof Error ? e.message : e);
      return json({ error: "internal" }, 500);
    }
  },
};

export default worker;
