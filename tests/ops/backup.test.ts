import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import type { SQL } from "drizzle-orm";
import { PgDialect, PgTable, getTableConfig } from "drizzle-orm/pg-core";

const h = vi.hoisted(() => ({ db: vi.fn() }));

vi.mock("@/lib/db", async () => ({ db: h.db, hasDatabase: () => true, schema: await vi.importActual("@/lib/db/schema") }));
// The store client resolves its local directory when it is loaded: keep the tests out of the project's own .data/.
vi.mock("@/lib/readmodel/store", () => ({ listKeys: async () => [], deleteKey: async () => undefined }));

import * as schema from "@/lib/db/schema";
import worker, { type BucketLike } from "../../infra/workers/store/src/index";
import { validSlug } from "@/lib/public/data";
import {
  BACKUP_PREFIX,
  CRITICAL_TABLES,
  KEEP_BACKUPS,
  MAX_BACKUP_BYTES,
  PAGE_ROWS,
  backupCritical,
  backupKey,
  backupsToDelete,
  pageQuery,
  putBackupBytes,
  referencedIds,
  type BackupDeps,
  type BackupFile,
  type BackupReader,
  type TableSpec,
} from "@/lib/ops/backup";

type Row = Record<string, unknown>;
const NOW = new Date("2026-12-20T06:07:30.000Z");

/** An in-memory database + object store behind the backup's dependencies. */
function world(tables: Record<string, Row[]> = {}) {
  const w = {
    tables,
    hasDb: true,
    stored: new Map<string, Uint8Array>(),
    pages: [] as { table: string; after: readonly unknown[] | null; limit: number; returned: number }[],
    snapshots: 0,
    hiddenCreators: [{ platform: "podcast", external_id: "feed-1", slug: "a-show" }] as Row[],
    hiddenBrands: [{ domain: "removed.example", slug: "removed" }] as Row[],
    brands: [
      { id: "3", domain: "notion.so", slug: "notion" },
      { id: "9", domain: "squarespace.com", slug: "squarespace" },
    ] as Row[],
    creators: [{ id: "5", platform: "podcast", external_id: "feed-5", slug: "another-show" }] as Row[],
    onPage: undefined as undefined | (() => void),
    deps: {} as BackupDeps,
  };
  const cmp = (a: unknown, b: unknown) => (typeof a === "number" && typeof b === "number" ? a - b : String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0);
  const keyCmp = (pk: readonly string[], a: Row, b: readonly unknown[]) => {
    for (let i = 0; i < pk.length; i++) {
      const c = cmp(a[pk[i]], b[i]);
      if (c) return c;
    }
    return 0;
  };
  const reader: BackupReader = {
    async page(table: TableSpec, after, limit) {
      w.onPage?.();
      const all = [...(w.tables[table.name] ?? [])].sort((a, b) => keyCmp(table.pk, a, table.pk.map((c) => b[c])));
      const rows = (after ? all.filter((r) => keyCmp(table.pk, r, after) > 0) : all).slice(0, limit);
      w.pages.push({ table: table.name, after, limit, returned: rows.length });
      return rows;
    },
    hiddenCreators: async () => w.hiddenCreators,
    hiddenBrands: async () => w.hiddenBrands,
    brandRefs: async (ids) => w.brands.filter((b) => ids.includes(Number(b.id))),
    creatorRefs: async (ids) => w.creators.filter((c) => ids.includes(Number(c.id))),
  };
  w.deps = {
    hasDatabase: () => w.hasDb,
    snapshot: async (fn) => {
      w.snapshots++;
      return fn(reader);
    },
    put: async (key, bytes) => {
      w.stored.set(key, bytes);
    },
    list: async (prefix) => [...w.stored.keys()].filter((k) => k.startsWith(prefix)),
    remove: async (key) => {
      w.stored.delete(key);
    },
  };
  return w;
}

const read = (bytes: Uint8Array) => JSON.parse(gunzipSync(bytes).toString("utf8")) as BackupFile;
const far = () => Date.now() + 120_000;

describe("what is backed up", () => {
  const tables = (Object.values(schema) as unknown[]).filter((t): t is PgTable => t instanceof PgTable).map((t) => getTableConfig(t));
  const byName = new Map(tables.map((t) => [t.name, t]));

  it("every listed table exists, and its cursor columns are exactly its primary key", () => {
    for (const spec of CRITICAL_TABLES) {
      const t = byName.get(spec.name);
      expect(t, spec.name).toBeDefined();
      const pk = t!.primaryKeys.length ? t!.primaryKeys[0].columns.map((c) => c.name) : t!.columns.filter((c) => c.primary).map((c) => c.name);
      expect([...spec.pk], spec.name).toEqual(pk);
    }
  });

  it("covers every table that holds a user's own rows, except the ones derived from events", () => {
    const derived = ["matches", "digests", "notifications"];
    const userTables = tables.filter((t) => t.columns.some((c) => c.name === "user_id")).map((t) => t.name);
    const listed = new Set(CRITICAL_TABLES.map((t) => t.name));
    for (const name of userTables) expect(listed.has(name) || derived.includes(name), `${name} holds user rows: back it up or list it as derived`).toBe(true);
    for (const name of derived) expect(listed.has(name), name).toBe(false);
    for (const name of ["users", "subscriptions", "stripe_events", "alert_rules", "follows", "deals", "push_subscriptions", "usage_counters", "contact_messages", "opt_outs"]) {
      expect(listed.has(name), name).toBe(true);
    }
  });

  it("leaves out everything the pipeline rebuilds", () => {
    const listed = new Set(CRITICAL_TABLES.map((t) => t.name));
    for (const name of ["brands", "creators", "content_items", "sponsorships", "creator_programs", "intel_events", "error_groups", "ops_log", "rate_limits", "gsc_daily", "inbox_messages"]) {
      expect(listed.has(name), name).toBe(false);
    }
  });
});

describe("backupCritical", () => {
  it("writes one gzipped JSON for the day with every table's rows, the hidden lists and the id references", async () => {
    const w = world({
      users: [
        { id: "user_b", email: "b@example.com", created_at: new Date("2026-12-01T00:00:00Z") },
        { id: "user_a", email: "a@example.com", created_at: new Date("2026-11-01T00:00:00Z") },
      ],
      subscriptions: [{ id: "sub_1", user_id: "user_a", plan: "pro", status: "active" }],
      alert_rules: [{ id: "r1", user_id: "user_a", filters: { brandIds: [9], creatorIds: ["5"], categories: ["tech"] } }],
      follows: [{ user_id: "user_a", target_type: "brand", target_id: "3" }],
      deals: [{ id: "d1", user_id: "user_a", brand_id: null, brand_name: "Typed by hand" }],
      contact_messages: [{ id: "1", email: "reader@example.com", message: "hello" }],
    });
    const result = await backupCritical({ deadline: far(), now: NOW }, w.deps);
    expect(result).not.toBeNull();
    expect(result!.key).toBe("backups/critical-2026-12-20.json.gz");
    expect(result!.tables).toBe(CRITICAL_TABLES.length);
    expect(result!.rows).toBe(7);
    expect(w.snapshots).toBe(1);

    const bytes = w.stored.get(result!.key)!;
    expect(result!.bytes).toBe(bytes.byteLength);
    // gzip magic number: the body is binary, not JSON text.
    expect([bytes[0], bytes[1]]).toEqual([0x1f, 0x8b]);
    const file = read(bytes);
    expect(file.v).toBe(1);
    expect(file.kind).toBe("critical-backup");
    expect(file.at).toBe(NOW.toISOString());
    expect(Object.keys(file.tables).sort()).toEqual(CRITICAL_TABLES.map((t) => t.name).sort());
    // Rows keep their SQL column names and come out in primary-key order.
    expect(file.tables.users).toEqual([
      { id: "user_a", email: "a@example.com", created_at: "2026-11-01T00:00:00.000Z" },
      { id: "user_b", email: "b@example.com", created_at: "2026-12-01T00:00:00.000Z" },
    ]);
    expect(file.tables.opt_outs).toEqual([]);
    expect(file.decisions).toEqual({ hidden_creators: w.hiddenCreators, hidden_brands: w.hiddenBrands });
    expect(file.refs.brands.map((b) => b.domain)).toEqual(["notion.so", "squarespace.com"]);
    expect(file.refs.creators).toEqual([{ id: "5", platform: "podcast", external_id: "feed-5", slug: "another-show" }]);
  });

  it("reads a table larger than a page in pages, by primary key, without skipping or repeating a row", async () => {
    expect(PAGE_ROWS).toBe(50_000);
    const follows = Array.from({ length: 23 }, (_, i) => ({ user_id: `user_${String(i % 4)}`, target_type: i % 2 ? "brand" : "creator", target_id: 100 + i }));
    const stripe = Array.from({ length: 10 }, (_, i) => ({ id: `evt_${String(i).padStart(3, "0")}`, type: "invoice.paid" }));
    const w = world({ follows, stripe_events: stripe });
    const result = await backupCritical({ deadline: far(), now: NOW, pageRows: 5 }, w.deps);
    const file = read(w.stored.get(result!.key)!);

    expect(file.tables.follows).toHaveLength(23);
    expect(new Set(file.tables.follows.map((r) => `${r.user_id}|${r.target_type}|${r.target_id}`)).size).toBe(23);
    expect(file.tables.stripe_events.map((r) => r.id)).toEqual(stripe.map((r) => r.id));

    const followPages = w.pages.filter((p) => p.table === "follows");
    expect(followPages.map((p) => p.returned)).toEqual([5, 5, 5, 5, 3]);
    expect(followPages[0].after).toBeNull();
    // Each next page starts after the last row of the previous one, on the whole composite key.
    expect(followPages[1].after).toHaveLength(3);
    // Exactly one page for a table that fits, plus the empty page that proves a full last page was the end.
    expect(w.pages.filter((p) => p.table === "stripe_events").map((p) => p.returned)).toEqual([5, 5, 0]);
    expect(w.pages.filter((p) => p.table === "users").map((p) => p.returned)).toEqual([0]);
    expect(w.pages.every((p) => p.limit === 5)).toBe(true);
  });

  it("uses 50,000-row pages by default", async () => {
    const w = world({ users: [{ id: "u1" }] });
    await backupCritical({ deadline: far(), now: NOW }, w.deps);
    expect(w.pages.every((p) => p.limit === 50_000)).toBe(true);
  });

  it("keeps the newest 14 daily files and leaves anything else under the prefix alone", async () => {
    const w = world({ users: [{ id: "u1" }] });
    const day = (n: number) => new Date(Date.UTC(2026, 11, 20) - n * 86_400_000);
    for (let n = 1; n <= 20; n++) w.stored.set(backupKey(day(n)), new Uint8Array([1]));
    w.stored.set("backups/critical-manual-before-migration.json.gz", new Uint8Array([2]));
    w.stored.set("backups/critical-2026-12-01.json.gz.part", new Uint8Array([3]));

    await backupCritical({ deadline: far(), now: NOW }, w.deps);
    const daily = [...w.stored.keys()].filter((k) => /^backups\/critical-\d{4}-\d{2}-\d{2}\.json\.gz$/.test(k)).sort();
    expect(daily).toHaveLength(KEEP_BACKUPS);
    expect(KEEP_BACKUPS).toBe(14);
    expect(daily[daily.length - 1]).toBe("backups/critical-2026-12-20.json.gz");
    expect(daily[0]).toBe("backups/critical-2026-12-07.json.gz");
    expect(w.stored.has("backups/critical-manual-before-migration.json.gz")).toBe(true);
    expect(w.stored.has("backups/critical-2026-12-01.json.gz.part")).toBe(true);
  });

  it("a second run on the same day replaces that day's file", async () => {
    const w = world({ users: [{ id: "u1" }] });
    await backupCritical({ deadline: far(), now: NOW }, w.deps);
    w.tables.users.push({ id: "u2" });
    const again = await backupCritical({ deadline: far(), now: new Date(NOW.getTime() + 3_600_000) }, w.deps);
    expect([...w.stored.keys()]).toEqual(["backups/critical-2026-12-20.json.gz"]);
    expect(read(w.stored.get(again!.key)!).tables.users).toHaveLength(2);
  });

  it("writes nothing when the deadline is already too close", async () => {
    const w = world({ users: [{ id: "u1" }] });
    expect(await backupCritical({ deadline: Date.now() + 1_000, now: NOW }, w.deps)).toBeNull();
    expect(w.stored.size).toBe(0);
    expect(w.snapshots).toBe(0);
  });

  it("writes nothing — never a partial file — when the deadline passes while reading", async () => {
    const w = world({ users: Array.from({ length: 40 }, (_, i) => ({ id: `u${String(i).padStart(2, "0")}` })) });
    w.stored.set("backups/critical-2026-12-19.json.gz", new Uint8Array([9]));
    const deadline = { at: far() };
    let pages = 0;
    w.onPage = () => {
      if (++pages === 3) deadline.at = Date.now() - 1;
    };
    const opts = {
      get deadline() {
        return deadline.at;
      },
      now: NOW,
      pageRows: 5,
    };
    expect(await backupCritical(opts, w.deps)).toBeNull();
    // Yesterday's whole backup is still the newest one; nothing was pruned either.
    expect([...w.stored.keys()]).toEqual(["backups/critical-2026-12-19.json.gz"]);
  });

  it("returns null without a database", async () => {
    const w = world();
    w.hasDb = false;
    expect(await backupCritical({ deadline: far(), now: NOW }, w.deps)).toBeNull();
    expect(w.snapshots).toBe(0);
  });

  it("throws when a read or the write fails (a missing backup must be loud), and keeps the older files", async () => {
    const w = world({ users: [{ id: "u1" }] });
    w.stored.set("backups/critical-2026-12-19.json.gz", new Uint8Array([9]));
    w.deps.put = async () => {
      throw new Error("store PUT backups/critical-2026-12-20.json.gz: 503");
    };
    await expect(backupCritical({ deadline: far(), now: NOW }, w.deps)).rejects.toThrow("503");
    expect([...w.stored.keys()]).toEqual(["backups/critical-2026-12-19.json.gz"]);

    const broken = world();
    broken.deps.snapshot = async () => {
      throw new Error("canceling statement due to statement timeout");
    };
    await expect(backupCritical({ deadline: far(), now: NOW }, broken.deps)).rejects.toThrow("statement timeout");
    expect(broken.stored.size).toBe(0);
  });

  it("a failed prune does not fail a backup that was written", async () => {
    const w = world({ users: [{ id: "u1" }] });
    w.deps.list = async () => {
      throw new Error("store LIST backups/: 500");
    };
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const result = await backupCritical({ deadline: far(), now: NOW }, w.deps);
      expect(result?.key).toBe("backups/critical-2026-12-20.json.gz");
      expect(w.stored.has(result!.key)).toBe(true);
    } finally {
      quiet.mockRestore();
    }
  });
});

describe("helpers", () => {
  it("backupKey is the UTC day", () => {
    expect(BACKUP_PREFIX).toBe("backups/");
    expect(backupKey(new Date("2026-12-31T23:59:59Z"))).toBe("backups/critical-2026-12-31.json.gz");
    expect(backupKey(new Date("2027-01-01T00:00:00Z"))).toBe("backups/critical-2027-01-01.json.gz");
  });

  it("backupsToDelete keeps the newest N by date and ignores other names", () => {
    const keys = ["backups/critical-2026-12-03.json.gz", "backups/critical-2026-12-01.json.gz", "backups/notes.txt", "backups/critical-2026-12-02.json.gz", "rm/v1/home.json"];
    expect(backupsToDelete(keys, 2)).toEqual(["backups/critical-2026-12-01.json.gz"]);
    expect(backupsToDelete(keys, 14)).toEqual([]);
    expect(backupsToDelete(keys, 0)).toHaveLength(3);
  });

  it("referencedIds collects brand and creator ids from follows, deals, outlets and rule filters", () => {
    expect(
      referencedIds({
        follows: [
          { target_type: "brand", target_id: "12" },
          { target_type: "creator", target_id: 7 },
          { target_type: "brand", target_id: "not a number" },
        ],
        deals: [{ brand_id: 12 }, { brand_id: null }, { brand_id: "40" }],
        profiles: [{ creator_id: "8" }, { creator_id: null }],
        alert_rules: [{ filters: { brandIds: [3, "4", -1, 0, 1.5], creatorIds: [7, 9] } }, { filters: null }, { filters: { brandIds: "oops" } }],
      }),
    ).toEqual({ brands: [3, 4, 12, 40], creators: [7, 8, 9] });
    expect(referencedIds({})).toEqual({ brands: [], creators: [] });
  });

  it("pageQuery is a keyset page on the whole primary key", () => {
    const dialect = new PgDialect();
    const first = dialect.sqlToQuery(pageQuery({ name: "users", pk: ["id"] }, null, 50_000));
    expect(first.sql).toBe('select * from "users" order by "id" limit $1');
    expect(first.params).toEqual([50_000]);
    const next = dialect.sqlToQuery(pageQuery({ name: "follows", pk: ["user_id", "target_type", "target_id"] }, ["user_a", "brand", "12"], 50_000));
    expect(next.sql).toBe('select * from "follows" where ("user_id", "target_type", "target_id") > ($1, $2, $3) order by "user_id", "target_type", "target_id" limit $4');
    expect(next.params).toEqual(["user_a", "brand", "12", 50_000]);
  });

  it("the size guard sits under the store's 25 MB body limit", () => {
    expect(MAX_BACKUP_BYTES).toBeLessThan(25 * 1024 * 1024);
  });
});

describe("putBackupBytes (binary write to the object store)", () => {
  const bytes = new Uint8Array([0x1f, 0x8b, 0x08, 0x00, 0xff, 0xfe, 0x00, 0x80]);
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("PUTs the exact bytes to the gateway with the bearer token, never to a public path", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        calls.push({ url, init });
        return new Response("{}", { status: 200 });
      }),
    );
    vi.stubEnv("STORE_URL", "https://store.example.workers.dev/");
    vi.stubEnv("STORE_TOKEN", "token-for-tests");
    await putBackupBytes("backups/critical-2026-12-20.json.gz", bytes);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://store.example.workers.dev/o/backups/critical-2026-12-20.json.gz");
    expect(calls[0].init.method).toBe("PUT");
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers.authorization).toBe("Bearer token-for-tests");
    expect(headers["content-type"]).toBe("application/gzip");
    const sent = new Uint8Array(await (calls[0].init.body as Blob).arrayBuffer());
    expect([...sent]).toEqual([...bytes]);
  });

  it("throws when the gateway refuses", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 413 })));
    vi.stubEnv("STORE_URL", "https://store.example.workers.dev");
    vi.stubEnv("STORE_TOKEN", "token-for-tests");
    await expect(putBackupBytes("backups/critical-2026-12-20.json.gz", bytes)).rejects.toThrow("store PUT backups/critical-2026-12-20.json.gz: 413");
  });

  it("without a configured store, writes the same bytes under .data/store/ (local development)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pw-backup-"));
    vi.stubEnv("STORE_URL", "");
    vi.stubEnv("STORE_TOKEN", "");
    vi.spyOn(process, "cwd").mockReturnValue(dir);
    try {
      await putBackupBytes("backups/critical-2026-12-20.json.gz", bytes);
      expect([...readFileSync(join(dir, ".data", "store", "backups", "critical-2026-12-20.json.gz"))]).toEqual([...bytes]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("a backup cannot be read from the web", () => {
  const KEY = "backups/critical-2026-12-20.json.gz";
  const TOKEN = "t".repeat(48);

  it("the store gateway answers 401 for backups/ without the bearer token, before the bucket is touched", async () => {
    const touched: string[] = [];
    const refuse = (op: string) => async () => {
      touched.push(op);
      throw new Error(`bucket.${op} reached without authorization`);
    };
    const bucket = { get: refuse("get"), head: refuse("head"), put: refuse("put"), delete: refuse("delete"), list: refuse("list") } as unknown as BucketLike;
    const anonymous = (path: string, init: RequestInit = {}) => worker.fetch(new Request(`https://store.example${path}`, init), { BUCKET: bucket, STORE_TOKEN: TOKEN });
    for (const res of [
      await anonymous(`/o/${KEY}`),
      await anonymous(`/o/${KEY}`, { method: "HEAD" }),
      await anonymous("/list?prefix=backups/"),
      await anonymous(`/o/${KEY}`, { method: "DELETE" }),
      await anonymous(`/o/${KEY}`, { headers: { authorization: "Bearer guess" } }),
      await anonymous(`/${KEY}`),
    ]) {
      expect(res.status).toBe(401);
    }
    expect(touched).toEqual([]);
  });

  it("no public page can be pointed at it: slugs that become store keys cannot leave the read-model prefix", () => {
    for (const slug of ["../../backups/critical-2026-12-20", "..%2F..%2Fbackups", "backups/critical-2026-12-20.json.gz", "a/b", "a.b", ".."]) {
      expect(validSlug(slug), slug).toBe(false);
    }
  });
});

describe("with the real dependencies (a recording database, the local file store)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    h.db.mockReset();
  });

  it("reads everything inside one read-only REPEATABLE READ transaction and writes the day's file", async () => {
    const dialect = new PgDialect();
    const queries: { sql: string; params: unknown[] }[] = [];
    const txOptions: unknown[] = [];
    let outside = 0;
    const answer = (text: string): Row[] => {
      if (text.startsWith('select * from "users"')) return [{ id: "user_a", email: "a@example.com" }];
      if (text.startsWith('select * from "follows"')) return [{ user_id: "user_a", target_type: "brand", target_id: "3" }];
      if (text.includes("from creators where hidden")) return [{ platform: "podcast", external_id: "feed-1", slug: "a-show" }];
      if (text.includes("from brands where id in")) return [{ id: "3", domain: "notion.so", slug: "notion" }];
      return [];
    };
    h.db.mockImplementation(() => ({
      execute: async () => {
        outside++;
        return { rows: [] };
      },
      transaction: async (fn: (tx: { execute: (q: SQL) => Promise<{ rows: Row[] }> }) => Promise<unknown>, options: unknown) => {
        txOptions.push(options);
        return fn({
          execute: async (q) => {
            const built = dialect.sqlToQuery(q);
            const text = built.sql.replace(/\s+/g, " ").trim();
            queries.push({ sql: text, params: built.params });
            return { rows: answer(text) };
          },
        });
      },
    }));
    const dir = mkdtempSync(join(tmpdir(), "pw-backup-real-"));
    vi.stubEnv("STORE_URL", "");
    vi.stubEnv("STORE_TOKEN", "");
    vi.spyOn(process, "cwd").mockReturnValue(dir);
    try {
      const result = await backupCritical({ deadline: far(), now: NOW });
      expect(result).toMatchObject({ key: "backups/critical-2026-12-20.json.gz", tables: CRITICAL_TABLES.length, rows: 2 });
      expect(txOptions).toEqual([{ isolationLevel: "repeatable read", accessMode: "read only" }]);
      // Nothing is read outside the snapshot.
      expect(outside).toBe(0);

      const texts = queries.map((q) => q.sql);
      for (const t of CRITICAL_TABLES) {
        expect(texts, t.name).toContain(`select * from "${t.name}" order by ${t.pk.map((c) => `"${c}"`).join(", ")} limit $1`);
      }
      expect(queries.find((q) => q.sql.startsWith('select * from "users"'))!.params).toEqual([PAGE_ROWS]);
      expect(texts).toContain("select platform, external_id, slug from creators where hidden order by id limit $1");
      expect(texts).toContain("select domain, slug from brands where hidden order by id limit $1");
      expect(texts).toContain("select id, domain, slug from brands where id in ($1) order by id");
      // No creator is referenced, so no creator lookup is made; and no rebuildable table is ever read whole.
      expect(texts.some((t) => t.includes("from creators where id in"))).toBe(false);
      expect(texts.some((t) => /select \* from "(brands|creators|sponsorships|content_items|intel_events)"/.test(t))).toBe(false);

      const file = read(readFileSync(join(dir, ".data", "store", "backups", "critical-2026-12-20.json.gz")));
      expect(file.tables.users).toEqual([{ id: "user_a", email: "a@example.com" }]);
      expect(file.decisions.hidden_creators).toEqual([{ platform: "podcast", external_id: "feed-1", slug: "a-show" }]);
      expect(file.refs.brands).toEqual([{ id: "3", domain: "notion.so", slug: "notion" }]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
