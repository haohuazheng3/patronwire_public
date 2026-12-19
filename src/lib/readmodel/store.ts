/**
 * Object store for the public read model (and other blobs: raw snapshots of program pages, YouTube WebSub queue).
 * Production: R2 bucket "patronwire" behind the patronwire-store Worker (infra/workers/store), bearer STORE_TOKEN.
 * Local / CI without STORE_URL: files under .data/store/ (gitignored) so the site builds and renders empty states.
 *
 * Reads are cached by Next's data cache (`next.revalidate`), tagged "rm" + the key, so an ISR page regenerates
 * from the store, never from Neon. Writers call revalidateTag("rm") (or the key tag) after publishing.
 */
import { promises as fs } from "node:fs";
import { dirname, join } from "node:path";

const LOCAL_DIR = join(process.cwd(), ".data", "store");

function remote(): { url: string; token: string } | null {
  const url = process.env.STORE_URL;
  const token = process.env.STORE_TOKEN;
  return url && token ? { url: url.replace(/\/$/, ""), token } : null;
}

export function storeConfigured(): boolean {
  return remote() !== null;
}

/** Cache tag for one key (and "rm" for all of them). */
export function storeTag(key: string): string {
  return `store:${key}`.slice(0, 250);
}

/** Read a JSON object; null when missing or unreadable. `revalidate` seconds for the data cache (default 3600). */
export async function getJson<T>(key: string, opts: { revalidate?: number | false; noCache?: boolean } = {}): Promise<T | null> {
  const r = remote();
  if (!r) {
    try {
      return JSON.parse(await fs.readFile(join(LOCAL_DIR, key), "utf8")) as T;
    } catch {
      return null;
    }
  }
  try {
    const res = await fetch(`${r.url}/o/${encodeURI(key)}`, {
      headers: { authorization: `Bearer ${r.token}` },
      ...(opts.noCache ? { cache: "no-store" as const } : { next: { revalidate: opts.revalidate ?? 3600, tags: ["rm", storeTag(key)] } }),
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`store GET ${key}: ${res.status}`);
    return (await res.json()) as T;
  } catch (e) {
    console.error("[store] read failed", key, e instanceof Error ? e.message : e);
    return null;
  }
}

/** Write a JSON object (pretty-printing off). */
export async function putJson(key: string, value: unknown): Promise<void> {
  const body = JSON.stringify(value);
  await putRaw(key, body, "application/json; charset=utf-8");
}

export async function putRaw(key: string, body: string, contentType = "application/octet-stream"): Promise<void> {
  const r = remote();
  if (!r) {
    const p = join(LOCAL_DIR, key);
    await fs.mkdir(dirname(p), { recursive: true });
    await fs.writeFile(p, body);
    return;
  }
  const res = await fetch(`${r.url}/o/${encodeURI(key)}`, {
    method: "PUT",
    headers: { authorization: `Bearer ${r.token}`, "content-type": contentType },
    body,
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`store PUT ${key}: ${res.status}`);
}

export async function deleteKey(key: string): Promise<void> {
  const r = remote();
  if (!r) {
    await fs.rm(join(LOCAL_DIR, key), { force: true });
    return;
  }
  const res = await fetch(`${r.url}/o/${encodeURI(key)}`, { method: "DELETE", headers: { authorization: `Bearer ${r.token}` }, cache: "no-store" });
  if (!res.ok && res.status !== 404) throw new Error(`store DELETE ${key}: ${res.status}`);
}

/** List keys under a prefix (for pruning). */
export async function listKeys(prefix: string): Promise<string[]> {
  const r = remote();
  if (!r) {
    const out: string[] = [];
    async function walk(dir: string, rel: string) {
      let entries: import("node:fs").Dirent[] = [];
      try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        const k = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) await walk(join(dir, e.name), k);
        else if (k.startsWith(prefix)) out.push(k);
      }
    }
    await walk(LOCAL_DIR, "");
    return out;
  }
  const keys: string[] = [];
  let cursor = "";
  for (let i = 0; i < 100; i++) {
    const res = await fetch(`${r.url}/list?prefix=${encodeURIComponent(prefix)}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, {
      headers: { authorization: `Bearer ${r.token}` },
      cache: "no-store",
    });
    if (!res.ok) throw new Error(`store LIST ${prefix}: ${res.status}`);
    const j = (await res.json()) as { keys: string[]; cursor?: string | null };
    keys.push(...j.keys);
    if (!j.cursor) break;
    cursor = j.cursor;
  }
  return keys;
}
