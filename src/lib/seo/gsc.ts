/**
 * Daily pull of Google Search Console search analytics into gsc_daily (date × query × page), run from the daily
 * cycle while the database is awake anyway.
 *
 * Auth is a Google service account (GOOGLE_SERVICE_ACCOUNT_B64: the JSON key file, base64) that the owner has added
 * as a user of the Search Console property. The key signs an RS256 JWT with node:crypto, which is exchanged for a
 * short-lived access token of the read-only scope — no client library. Without the variable the pull is skipped;
 * a 403 from the API (the account is not a user of the property yet, or the API is not enabled in its project) is a
 * skip too, not an error: both are waiting on a person, and an error every day would only bury real ones.
 *
 * Search Console publishes a day two to three days late, so each run asks which dates have data and pulls the newest
 * DAYS_TO_PULL of them. Re-pulling a date is harmless: rows are upserted on (date, query, page), and the later pull
 * carries the settled numbers.
 *
 * Storage is bounded (the database has 1 GB in all): at most ROWS_PER_DAY rows per date — the API returns them
 * ordered by clicks, so the long tail of single-impression queries is what gets cut — and dates older than KEEP_DAYS
 * are deleted: about 200,000 rows at the very most.
 */
import { createSign } from "node:crypto";
import { sql } from "drizzle-orm";
import { db, hasDatabase, schema } from "@/lib/db";
import { env } from "@/lib/env";

export const GSC_SCOPE = "https://www.googleapis.com/auth/webmasters.readonly";
/** Fixed, never read from the key file: the signed assertion is only ever sent to Google's token endpoint. */
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GSC_API = "https://www.googleapis.com/webmasters/v3";
export const DAYS_TO_PULL = 3;
export const ROWS_PER_DAY = 500;
/** Thirteen months: enough to compare a month with the same month a year earlier. */
export const KEEP_DAYS = 400;
/** How far back to look for dates that have data. */
const LOOKBACK_DAYS = 10;
const HTTP_TIMEOUT_MS = 15_000;
/** A request is only started when a full timeout plus the write still fits before the deadline. */
const MIN_TIME_MS = HTTP_TIMEOUT_MS + 5_000;
const MAX_QUERY_CHARS = 500;
const MAX_PAGE_CHARS = 1_000;

export interface ServiceAccount {
  client_email: string;
  private_key: string;
}

export interface GscDailyRow {
  date: string;
  query: string;
  page: string;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
}

export interface GscApiRow {
  keys?: string[];
  clicks?: number;
  impressions?: number;
  ctr?: number;
  position?: number;
}

export type GscResult = { days: number; rows: number } | { skipped: string };

export interface GscDeps {
  /** The base64 service-account key, "" when not configured. */
  serviceAccountB64: () => string;
  siteUrl: () => string;
  hasDatabase: () => boolean;
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  upsert: (rows: GscDailyRow[]) => Promise<void>;
  /** Deletes rows dated before `before` (YYYY-MM-DD). */
  prune: (before: string) => Promise<void>;
}

/** The key file from its base64 form; null when it is not a service-account key. */
export function parseServiceAccount(b64: string): ServiceAccount | null {
  try {
    const j = JSON.parse(Buffer.from(b64.trim(), "base64").toString("utf8")) as Partial<ServiceAccount> | null;
    if (!j || typeof j.client_email !== "string" || typeof j.private_key !== "string" || !j.private_key.includes("PRIVATE KEY")) return null;
    return { client_email: j.client_email, private_key: j.private_key };
  } catch {
    return null;
  }
}

const b64url = (v: string) => Buffer.from(v, "utf8").toString("base64url");

/** The OAuth JWT-bearer assertion for the read-only Search Console scope, valid ten minutes. */
export function signedAssertion(sa: ServiceAccount, nowSec: number): string {
  const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64url(JSON.stringify({ iss: sa.client_email, scope: GSC_SCOPE, aud: GOOGLE_TOKEN_URL, iat: nowSec, exp: nowSec + 600 }));
  const signature = createSign("RSA-SHA256").update(`${head}.${claims}`).sign(sa.private_key).toString("base64url");
  return `${head}.${claims}.${signature}`;
}

/** The domain property of the site: "sc-domain:patronwire.com" (covers every protocol and subdomain). */
export function gscProperty(siteUrl: string): string {
  return `sc-domain:${new URL(siteUrl).hostname.replace(/^www\./, "")}`;
}

const day = (d: Date) => d.toISOString().slice(0, 10);

/** API rows of one date (dimensions query, page) → table rows; malformed rows dropped, one row per key. */
export function toDailyRows(date: string, apiRows: readonly GscApiRow[]): GscDailyRow[] {
  const seen = new Map<string, GscDailyRow>();
  for (const r of apiRows) {
    const query = typeof r.keys?.[0] === "string" ? r.keys[0].slice(0, MAX_QUERY_CHARS) : "";
    const page = typeof r.keys?.[1] === "string" ? r.keys[1].slice(0, MAX_PAGE_CHARS) : "";
    if (!query || !page) continue;
    const key = `${query}\u0000${page}`;
    // Truncation can make two keys equal; the API orders by clicks, so the first one is the one to keep.
    if (seen.has(key)) continue;
    const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
    seen.set(key, { date, query, page, clicks: Math.round(n(r.clicks)), impressions: Math.round(n(r.impressions)), ctr: n(r.ctr), position: n(r.position) });
  }
  return [...seen.values()];
}

class NoAccess extends Error {}

/** POST, parsed JSON back. A 403 throws NoAccess only where `forbiddenIsNoAccess` says so (the Search Console API itself). */
async function postJson(deps: GscDeps, url: string, headers: Record<string, string>, body: string, forbiddenIsNoAccess = false): Promise<unknown> {
  const res = await deps.fetch(url, { method: "POST", headers, body, cache: "no-store", signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) });
  const text = await res.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (res.ok) return json;
  // Google's error bodies name the problem and carry no credentials: {error: {message}} or {error, error_description}.
  const e = (json ?? {}) as { error?: { message?: string } | string; error_description?: string };
  const why = (typeof e.error === "string" ? `${e.error}${e.error_description ? `: ${e.error_description}` : ""}` : (e.error?.message ?? "")).slice(0, 200);
  if (res.status === 403 && forbiddenIsNoAccess) {
    console.warn(`[gsc] 403 from ${new URL(url).host}: ${why || "forbidden"}`);
    throw new NoAccess(why);
  }
  throw new Error(`${new URL(url).host} answered ${res.status}${why ? `: ${why}` : ""}`);
}

async function accessToken(deps: GscDeps, sa: ServiceAccount, nowSec: number): Promise<string> {
  const body = new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: signedAssertion(sa, nowSec) }).toString();
  const j = (await postJson(deps, GOOGLE_TOKEN_URL, { "content-type": "application/x-www-form-urlencoded" }, body)) as { access_token?: string } | null;
  if (!j?.access_token) throw new Error("google token endpoint answered without an access token");
  return j.access_token;
}

async function searchAnalytics(deps: GscDeps, token: string, property: string, query: Record<string, unknown>): Promise<GscApiRow[]> {
  const url = `${GSC_API}/sites/${encodeURIComponent(property)}/searchAnalytics/query`;
  const j = (await postJson(deps, url, { authorization: `Bearer ${token}`, "content-type": "application/json" }, JSON.stringify(query), true)) as { rows?: GscApiRow[] } | null;
  return Array.isArray(j?.rows) ? j.rows : [];
}

const { gscDaily } = schema;

const defaultDeps: GscDeps = {
  serviceAccountB64: () => env.googleServiceAccountB64(),
  siteUrl: () => env.siteUrl(),
  hasDatabase,
  fetch: (url, init) => fetch(url, init),
  async upsert(rows) {
    for (let i = 0; i < rows.length; i += 500) {
      await db()
        .insert(gscDaily)
        .values(rows.slice(i, i + 500))
        .onConflictDoUpdate({
          target: [gscDaily.date, gscDaily.query, gscDaily.page],
          set: { clicks: sql`excluded.clicks`, impressions: sql`excluded.impressions`, ctr: sql`excluded.ctr`, position: sql`excluded.position` },
        });
    }
  },
  async prune(before) {
    await db().execute(sql`delete from gsc_daily where ctid in (select ctid from gsc_daily where date < ${before}::date limit 20000)`);
  },
};

/**
 * Pulls the newest DAYS_TO_PULL published dates. `{ skipped }` when there is nothing to do yet ("not configured",
 * "no database", "no time", "no access"); throws for anything that is actually broken (a malformed key, Google
 * refusing the key, a failed write) so the cycle records it. Stops between requests once the deadline is near and
 * reports what it finished — the next daily run pulls the same dates again.
 */
export async function pullGscDaily(opts: { deadline: number; now?: Date }, deps: GscDeps = defaultDeps): Promise<GscResult> {
  const raw = deps.serviceAccountB64().trim();
  // "[SENSITIVE]"-style placeholders are what a pulled env file holds in place of a secret: not a key.
  if (!raw || raw.startsWith("[")) return { skipped: "not configured" };
  if (!deps.hasDatabase()) return { skipped: "no database" };
  const sa = parseServiceAccount(raw);
  if (!sa) throw new Error("GOOGLE_SERVICE_ACCOUNT_B64 is set but is not a base64 service-account key file");
  const timeLeft = () => opts.deadline - Date.now();
  if (timeLeft() < 2 * MIN_TIME_MS) return { skipped: "no time" };

  const now = opts.now ?? new Date();
  const property = gscProperty(deps.siteUrl());
  let days = 0;
  let rows = 0;
  try {
    const token = await accessToken(deps, sa, Math.floor(now.getTime() / 1000));
    const published = await searchAnalytics(deps, token, property, {
      startDate: day(new Date(now.getTime() - LOOKBACK_DAYS * 86_400_000)),
      endDate: day(now),
      dimensions: ["date"],
      rowLimit: LOOKBACK_DAYS + 5,
    });
    const dates = published
      .map((r) => r.keys?.[0] ?? "")
      .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
      .sort()
      .reverse()
      .slice(0, DAYS_TO_PULL);
    for (const date of dates) {
      if (timeLeft() < MIN_TIME_MS) break;
      const apiRows = await searchAnalytics(deps, token, property, { startDate: date, endDate: date, dimensions: ["query", "page"], rowLimit: ROWS_PER_DAY });
      const table = toDailyRows(date, apiRows);
      if (table.length) await deps.upsert(table);
      days++;
      rows += table.length;
    }
  } catch (e) {
    if (e instanceof NoAccess) return { skipped: "no access" };
    throw e;
  }
  if (timeLeft() > 5_000) await deps.prune(day(new Date(now.getTime() - KEEP_DAYS * 86_400_000)));
  return { days, rows };
}
