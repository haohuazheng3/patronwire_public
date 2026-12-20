/**
 * Daily backup of the data that cannot be rebuilt, kept outside the database: the copy that survives a bad
 * migration, a dropped table noticed days later, or the loss of the database project itself.
 *
 * What goes in: accounts and everything people typed or paid for (users, their outlets, the subscription mirror,
 * the Stripe event ledger, alert rules, follows, the deal pipeline, push devices, usage counters), what strangers
 * sent us (contact messages, removal requests), and the human decisions that sit inside otherwise rebuildable data
 * (source switches, and which creators and brands were hidden — a rebuilt graph must not bring a removed page back).
 * What stays out: brands, creators, content, sponsorships, programs, events — the pipeline collects them again — and
 * the alert inbox / send log, which is derived from events and only meaningful next to the event ids it points at.
 *
 * Where: one gzipped JSON per UTC day at backups/critical-YYYY-MM-DD.json.gz in the object store (a second run on
 * the same day replaces that day's file), newest KEEP_BACKUPS kept. The store gateway serves nothing without the
 * bearer token and public pages only ever read keys under the read-model prefix that end in .json, so the file is
 * not reachable from the web. It holds emails and push credentials: never copy it anywhere public.
 *
 * All tables are read inside one REPEATABLE READ, read-only transaction, so the file is one consistent snapshot. A
 * run that would pass its deadline writes nothing and returns null: a partial file must never replace a whole one.
 *
 * RESTORE (by hand, from a machine with curl, jq, psql, and STORE_URL, STORE_TOKEN and the target DATABASE_URL):
 *  1. curl -fsS -H "authorization: Bearer $STORE_TOKEN" "$STORE_URL/o/backups/critical-YYYY-MM-DD.json.gz" | gunzip > backup.json
 *  2. Create the schema first (npm run db:migrate): the file holds rows, not table definitions.
 *  3. Load the rows that are missing, table by table (any order — there are no foreign keys). Save these two lines
 *     as restore.sql:
 *       \set rows `cat rows.json`
 *       insert into :"t" select * from jsonb_populate_recordset(null:: :"t", :'rows'::jsonb) on conflict do nothing;
 *     and run:
 *       for t in $(jq -r '.tables | keys[]' backup.json); do
 *         jq -c ".tables.$t" backup.json > rows.json && psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -v t="$t" -f restore.sql
 *       done
 *     Row keys are the SQL column names, so they map by name; ON CONFLICT DO NOTHING leaves surviving rows alone.
 *     A column missing from a row becomes NULL, not its default: for a NOT NULL column added after the backup was
 *     taken, add the value to the JSON first (jq '.tables.users |= map(. + {new_column: false})').
 *  4. Move the id sequences past the restored rows:
 *       select setval(pg_get_serial_sequence('contact_messages', 'id'), (select coalesce(max(id), 1) from contact_messages));
 *       select setval(pg_get_serial_sequence('opt_outs', 'id'), (select coalesce(max(id), 1) from opt_outs));
 *  5. Only if brands / creators were rebuilt as well (their numeric ids changed): follows.target_id, deals.brand_id,
 *     profiles.creator_id and the brandIds / creatorIds inside alert_rules.filters still hold the old ids. "refs"
 *     maps every old id to its natural key (brand domain; creator platform + external_id): look up the new id by
 *     that key and rewrite the rows before step 3. Then apply "decisions" again: hide the listed creators
 *     (hidden = true, tracked = false, matched on platform + external_id) and brands (hidden = true, matched on domain).
 */
import { promises as fs } from "node:fs";
import { dirname, join } from "node:path";
import { gzipSync } from "node:zlib";
import { sql, type SQL, type SQLChunk } from "drizzle-orm";
import { db, hasDatabase } from "@/lib/db";
import { deleteKey, listKeys } from "@/lib/readmodel/store";

export const BACKUP_PREFIX = "backups/";
const KEY_RE = /^backups\/critical-\d{4}-\d{2}-\d{2}\.json\.gz$/;
/** Daily files kept (two weeks: long enough to notice a problem after a holiday, small enough to cost nothing). */
export const KEEP_BACKUPS = 14;
/** A table with more rows than this is read in pages of this size, in primary-key order. */
export const PAGE_ROWS = 50_000;
/** The store gateway refuses bodies over 25 MB; stop with a clear error a little before that. */
export const MAX_BACKUP_BYTES = 24 * 1024 * 1024;
/** Reading stops (and nothing is written) when less than this is left before the deadline. */
const RESERVE_MS = 4_000;
/** Rows per reference / decision lookup (bounded: these are small extracts, never whole tables). */
const EXTRACT_LIMIT = 50_000;

export interface TableSpec {
  /** SQL table name. */
  name: string;
  /** Primary-key columns, in order: the page cursor. */
  pk: readonly string[];
}

/** Tables copied whole. Names and keys follow lib/db/schema.ts; a new table that holds what people typed belongs here. */
export const CRITICAL_TABLES: readonly TableSpec[] = [
  { name: "users", pk: ["id"] },
  { name: "profiles", pk: ["id"] },
  { name: "subscriptions", pk: ["id"] },
  { name: "stripe_events", pk: ["id"] },
  { name: "alert_rules", pk: ["id"] },
  { name: "follows", pk: ["user_id", "target_type", "target_id"] },
  { name: "deals", pk: ["id"] },
  { name: "push_subscriptions", pk: ["id"] },
  { name: "usage_counters", pk: ["user_id", "key"] },
  { name: "contact_messages", pk: ["id"] },
  { name: "opt_outs", pk: ["id"] },
  { name: "sources", pk: ["key"] },
];

type Row = Record<string, unknown>;

export interface BackupReader {
  /** Up to `limit` rows of `table` in primary-key order, after the key `after` (null = from the start). */
  page: (table: TableSpec, after: readonly unknown[] | null, limit: number) => Promise<Row[]>;
  /** Hidden creators as {platform, external_id, slug}. */
  hiddenCreators: (limit: number) => Promise<Row[]>;
  /** Hidden brands as {domain, slug}. */
  hiddenBrands: (limit: number) => Promise<Row[]>;
  /** {id, domain, slug} for the given brand ids. */
  brandRefs: (ids: readonly number[]) => Promise<Row[]>;
  /** {id, platform, external_id, slug} for the given creator ids. */
  creatorRefs: (ids: readonly number[]) => Promise<Row[]>;
}

export interface BackupDeps {
  hasDatabase: () => boolean;
  /** Runs `fn` against one consistent, read-only view of the database. */
  snapshot: <T>(fn: (read: BackupReader) => Promise<T>) => Promise<T>;
  put: (key: string, bytes: Uint8Array) => Promise<void>;
  list: (prefix: string) => Promise<string[]>;
  remove: (key: string) => Promise<void>;
}

export interface BackupFile {
  v: 1;
  kind: "critical-backup";
  at: string;
  /** Rows per table, keyed by SQL table name; each row keyed by SQL column name. */
  tables: Record<string, Row[]>;
  decisions: { hidden_creators: Row[]; hidden_brands: Row[] };
  refs: { brands: Row[]; creators: Row[] };
}

export interface BackupResult {
  tables: number;
  rows: number;
  bytes: number;
  key: string;
}

export function backupKey(at: Date): string {
  return `${BACKUP_PREFIX}critical-${at.toISOString().slice(0, 10)}.json.gz`;
}

/** The keys to delete so that only the newest `keep` daily files remain. Anything not named like a backup is left alone. */
export function backupsToDelete(keys: readonly string[], keep = KEEP_BACKUPS): string[] {
  return keys
    .filter((k) => KEY_RE.test(k))
    .sort()
    .reverse()
    .slice(Math.max(0, keep));
}

class OutOfTime extends Error {}

const positiveInt = (v: unknown): number | null => {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isSafeInteger(n) && n > 0 ? n : null;
};

/** The brand and creator ids the user rows point at (follows, deals, outlets, rule filters). Pure. */
export function referencedIds(tables: Record<string, Row[]>): { brands: number[]; creators: number[] } {
  const brands = new Set<number>();
  const creators = new Set<number>();
  const add = (set: Set<number>, v: unknown) => {
    const n = positiveInt(v);
    if (n !== null) set.add(n);
  };
  for (const f of tables.follows ?? []) add(f.target_type === "creator" ? creators : brands, f.target_id);
  for (const d of tables.deals ?? []) add(brands, d.brand_id);
  for (const p of tables.profiles ?? []) add(creators, p.creator_id);
  for (const r of tables.alert_rules ?? []) {
    const filters = (r.filters ?? {}) as { brandIds?: unknown; creatorIds?: unknown };
    if (Array.isArray(filters.brandIds)) for (const id of filters.brandIds) add(brands, id);
    if (Array.isArray(filters.creatorIds)) for (const id of filters.creatorIds) add(creators, id);
  }
  return { brands: [...brands].sort((a, b) => a - b), creators: [...creators].sort((a, b) => a - b) };
}

async function chunked(ids: readonly number[], fetchChunk: (ids: readonly number[]) => Promise<Row[]>, check: () => void): Promise<Row[]> {
  const out: Row[] = [];
  for (let i = 0; i < ids.length; i += 5_000) {
    check();
    out.push(...(await fetchChunk(ids.slice(i, i + 5_000))));
  }
  return out;
}

/**
 * Writes today's backup. Returns what was written, or null when nothing was (no database, or not enough time before
 * `deadline` — the next daily run tries again). Throws when a read or the write fails, or the file would be too large
 * for the store: the caller records that, a missing backup must be loud.
 */
export async function backupCritical(opts: { deadline: number; now?: Date; pageRows?: number }, deps: BackupDeps = defaultDeps): Promise<BackupResult | null> {
  if (!deps.hasDatabase()) return null;
  const check = () => {
    if (Date.now() > opts.deadline - RESERVE_MS) throw new OutOfTime();
  };
  const pageRows = Math.max(1, opts.pageRows ?? PAGE_ROWS);
  const at = opts.now ?? new Date();
  let file: BackupFile;
  try {
    check();
    file = await deps.snapshot(async (read) => {
      const tables: Record<string, Row[]> = {};
      for (const table of CRITICAL_TABLES) {
        const rows: Row[] = [];
        let after: unknown[] | null = null;
        for (;;) {
          check();
          const page = await read.page(table, after, pageRows);
          rows.push(...page);
          if (page.length < pageRows) break;
          const last = page[page.length - 1];
          after = table.pk.map((c) => last[c]);
        }
        tables[table.name] = rows;
      }
      check();
      const [hiddenCreators, hiddenBrands] = [await read.hiddenCreators(EXTRACT_LIMIT), await read.hiddenBrands(EXTRACT_LIMIT)];
      const ids = referencedIds(tables);
      const brands = await chunked(ids.brands.slice(0, EXTRACT_LIMIT), read.brandRefs, check);
      const creators = await chunked(ids.creators.slice(0, EXTRACT_LIMIT), read.creatorRefs, check);
      return { v: 1, kind: "critical-backup", at: at.toISOString(), tables, decisions: { hidden_creators: hiddenCreators, hidden_brands: hiddenBrands }, refs: { brands, creators } } satisfies BackupFile;
    });
    check();
  } catch (e) {
    if (e instanceof OutOfTime) return null;
    throw e;
  }
  const bytes = gzipSync(Buffer.from(JSON.stringify(file), "utf8"));
  if (bytes.byteLength > MAX_BACKUP_BYTES) throw new Error(`backup is ${bytes.byteLength} bytes, over the store's ${MAX_BACKUP_BYTES}-byte limit: it has to be split per table`);
  const key = backupKey(at);
  await deps.put(key, bytes);
  // Pruning is best effort: an old file left behind costs a few kilobytes, a failed prune must not fail the backup.
  try {
    for (const old of backupsToDelete(await deps.list(`${BACKUP_PREFIX}critical-`))) await deps.remove(old);
  } catch (e) {
    console.error("[backup] could not prune old backups", e instanceof Error ? e.message : e);
  }
  return { tables: CRITICAL_TABLES.length, rows: Object.values(file.tables).reduce((n, rows) => n + rows.length, 0), bytes: bytes.byteLength, key };
}

/* ------------------------------------------------------------------ database and store */

const commaList = (parts: SQLChunk[]): SQL => sql.join(parts, sql`, `);

/** `select * … where (pk…) > (after…) order by pk… limit n`: a keyset page, so a large table is never re-read from the top. */
export function pageQuery(table: TableSpec, after: readonly unknown[] | null, limit: number): SQL {
  const pk = commaList(table.pk.map((c) => sql.identifier(c)));
  const from = after ? sql` where (${pk}) > (${commaList(after.map((v) => sql`${v}`))})` : sql``;
  return sql`select * from ${sql.identifier(table.name)}${from} order by ${pk} limit ${limit}`;
}

/**
 * Binary write to the object store. lib/readmodel/store.ts only writes strings, and a gzip body sent as a string
 * would be re-encoded as UTF-8 and corrupted; same endpoint, same token, same local fallback directory.
 */
export async function putBackupBytes(key: string, bytes: Uint8Array): Promise<void> {
  const url = process.env.STORE_URL;
  const token = process.env.STORE_TOKEN;
  if (!url || !token) {
    const p = join(process.cwd(), ".data", "store", key);
    await fs.mkdir(dirname(p), { recursive: true });
    await fs.writeFile(p, bytes);
    return;
  }
  const res = await fetch(`${url.replace(/\/$/, "")}/o/${encodeURI(key)}`, {
    method: "PUT",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/gzip" },
    body: new Blob([bytes as Uint8Array<ArrayBuffer>]),
    cache: "no-store",
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new Error(`store PUT ${key}: ${res.status}`);
}

const defaultDeps: BackupDeps = {
  hasDatabase,
  snapshot: (fn) =>
    db().transaction(
      async (tx) => {
        const rows = async (q: SQL): Promise<Row[]> => (await tx.execute(q)).rows as Row[];
        return fn({
          page: (table, after, limit) => rows(pageQuery(table, after, limit)),
          hiddenCreators: (limit) => rows(sql`select platform, external_id, slug from creators where hidden order by id limit ${limit}`),
          hiddenBrands: (limit) => rows(sql`select domain, slug from brands where hidden order by id limit ${limit}`),
          brandRefs: (ids) => (ids.length ? rows(sql`select id, domain, slug from brands where id in ${[...ids]} order by id`) : Promise.resolve([])),
          creatorRefs: (ids) => (ids.length ? rows(sql`select id, platform, external_id, slug from creators where id in ${[...ids]} order by id`) : Promise.resolve([])),
        });
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    ),
  put: putBackupBytes,
  list: listKeys,
  remove: deleteKey,
};
