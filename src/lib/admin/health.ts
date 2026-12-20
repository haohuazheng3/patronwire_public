/**
 * Health verdicts shared by /api/health and the admin overview.
 *
 * Shallow (default, what every external probe calls): required env NAMES present, the Stripe mode (read off the key's
 * prefix, never the key), the object store answers, the build id. Never touches Neon — Neon free has 100 CU-h a month
 * and any query wakes it for 5 minutes, so a probe every few minutes would keep it awake around the clock. Deep
 * (?deep=1, authorised callers only): adds a database ping, the age of each cycle's heartbeat against its limit, and
 * the open errors — an unresolved error is a failed check, not a note.
 *
 * The heartbeat lives in the object store (lib/cycle.ts writes it after every cycle), so even the freshness verdict
 * needs no database.
 */
import { sql } from "drizzle-orm";
import type { Heartbeat } from "@/lib/cycle";
import { db, hasDatabase } from "@/lib/db";
import { getJson, storeConfigured } from "@/lib/readmodel/store";

/** Same key as HEARTBEAT_KEY in lib/cycle.ts (not imported: cycle.ts pulls the whole pipeline into this bundle). */
export const HEARTBEAT_STORE_KEY = "ops/heartbeat.json";

/** The Stripe secret key's names, in the order they are read: the organisation key first, the account key as fallback. */
export const STRIPE_KEY_ENV = ["STRIPE_ORG_API", "STRIPE_SECRET_KEY"] as const;

/**
 * Env names the site cannot run without. Only names are ever reported, never values. An entry "A|B" is one
 * requirement that either name satisfies (the Stripe key is read from two names, see STRIPE_KEY_ENV).
 */
export const REQUIRED_ENV = [
  "DATABASE_URL",
  "CLERK_SECRET_KEY",
  "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY",
  STRIPE_KEY_ENV.join("|"),
  "STRIPE_WEBHOOK_SECRET",
  "RESEND_API_KEY",
  "VAPID_PUBLIC_KEY",
  "VAPID_PRIVATE_KEY",
  "CRON_SECRET",
  "STORE_URL",
  "STORE_TOKEN",
  "ADMIN_SESSION_SECRET",
  "NEXT_PUBLIC_FLOWGLANCE_KEY",
] as const;

/**
 * Env names the site runs without, but worse: each one's absence silently degrades something. Shown as a warning in
 * deep health and on the admin overview (never fails the health check). Only names are reported, never values.
 */
export const RECOMMENDED_ENV: Readonly<Record<string, string>> = {
  UNSUBSCRIBE_SECRET: "alert and digest emails go out without a one-click unsubscribe link (RFC 8058 List-Unsubscribe-Post)",
};

/** The recommended names that are missing, each with what it costs. */
export function missingRecommended(get: (name: string) => string | undefined = envValue): { name: string; effect: string }[] {
  return missingEnv(Object.keys(RECOMMENDED_ENV), get).map((name) => ({ name, effect: RECOMMENDED_ENV[name] }));
}

/**
 * NEXT_PUBLIC_* values are inlined at build time (GitHub Actions writes them from repository Variables); they may not
 * exist in the runtime environment at all. Literal reads so the bundler inlines them; runtime env as a fallback.
 */
const BUILD_INLINED: Record<string, string | undefined> = {
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY,
  NEXT_PUBLIC_FLOWGLANCE_KEY: process.env.NEXT_PUBLIC_FLOWGLANCE_KEY,
};

export function envValue(name: string): string | undefined {
  return BUILD_INLINED[name] || process.env[name];
}

/** A value counts as set when non-empty and not a placeholder ("[SENSITIVE]" is what `vercel pull` writes). */
export function isSet(v: string | undefined | null): boolean {
  const s = (v ?? "").trim();
  return s.length > 0 && !s.startsWith("[");
}

/** The requirements that are not met. An "A|B" entry is met when either name is set, and reported as "A or B". */
export function missingEnv(names: readonly string[], get: (name: string) => string | undefined = envValue): string[] {
  return names.filter((n) => !n.split("|").some((alt) => isSet(get(alt)))).map((n) => n.split("|").join(" or "));
}

export type StripeMode = "live" | "test" | "not configured";

/**
 * Which Stripe the deployment talks to, from the secret key's prefix alone (sk_live_…, rk_live_…, sk_org_live_… are
 * live; the same with "test" are a sandbox). No API call and no database, so the shallow probe can carry it; the key
 * itself never leaves this function. Without the webhook secret, payments would be taken and never mirrored, so that
 * counts as not configured too. A publishable key (pk_…) in the secret slot is a misconfiguration, not a mode.
 */
export function stripeMode(get: (name: string) => string | undefined = envValue): StripeMode {
  const key = STRIPE_KEY_ENV.map((n) => get(n)).find((v) => isSet(v))?.trim() ?? "";
  if (!key || key.startsWith("pk_") || !isSet(get("STRIPE_WEBHOOK_SECRET"))) return "not configured";
  if (key.includes("_live_")) return "live";
  if (key.includes("_test_")) return "test";
  return "not configured";
}

/** Production must take real payments: anything but a live key there is a failed check. Elsewhere it is informational. */
export function stripeCheck(isProd: boolean, get: (name: string) => string | undefined = envValue): Check & { detail: StripeMode } {
  const detail = stripeMode(get);
  return { ok: !isProd || detail === "live", detail };
}

export interface Check {
  ok: boolean;
  detail?: string;
  /** Not counted against `ok` (shown for information). */
  warn?: boolean;
}

/** Minutes after which a cycle counts as late. Same limits as /api/cron/watchdog. */
export const CYCLE_LIMITS_MIN = { hourly: 150, daily: 26 * 60, weekly: 8 * 24 * 60 } as const;
export type CycleName = keyof typeof CYCLE_LIMITS_MIN;

export interface CycleState {
  cycle: CycleName;
  at: string | null;
  ageMin: number | null;
  limitMin: number;
  /** The last run finished without a failed stage. */
  lastOk: boolean | null;
  ms: number | null;
  state: "ok" | "warn" | "bad" | "idle";
  detail: string;
}

/**
 * Freshness of each cycle from the heartbeat. Late = bad. A run that finished with a failed stage = warn (one feed
 * being down must not turn the whole site red; the watchdog emails about it). No hourly heartbeat at all = bad (the
 * cron is not running); no daily/weekly yet = idle (a fresh deployment may not have reached its first run).
 */
export function cycleStates(hb: Heartbeat | null, now = Date.now()): CycleState[] {
  return (Object.keys(CYCLE_LIMITS_MIN) as CycleName[]).map((cycle) => {
    const limitMin = CYCLE_LIMITS_MIN[cycle];
    const h = hb?.[cycle];
    if (!h) {
      return {
        cycle, at: null, ageMin: null, limitMin, lastOk: null, ms: null,
        state: cycle === "hourly" ? "bad" : "idle",
        detail: cycle === "hourly" ? "no heartbeat yet" : "not run yet",
      };
    }
    const t = Date.parse(h.at);
    const ageMin = Number.isFinite(t) ? Math.max(0, Math.round((now - t) / 60_000)) : null;
    const late = ageMin == null || ageMin > limitMin;
    const state: CycleState["state"] = late ? "bad" : h.ok ? "ok" : "warn";
    const detail = late
      ? `last ran ${ageMin == null ? "at an unreadable time" : `${ageMin} min ago`} (limit ${limitMin} min)`
      : `${ageMin} min ago, ${h.ok ? "ok" : "finished with errors"}, ${Math.round(h.ms / 1000)} s`;
    return { cycle, at: h.at, ageMin, limitMin, lastOk: h.ok, ms: h.ms, state, detail };
  });
}

export function cyclesCheck(states: CycleState[]): Check {
  const bad = states.filter((s) => s.state === "bad");
  const warn = states.filter((s) => s.state === "warn");
  return {
    ok: bad.length === 0,
    warn: warn.length > 0,
    detail: states.map((s) => `${s.cycle}: ${s.detail}`).join("; "),
  };
}

export interface StoreProbe extends Check {
  ms: number;
  heartbeat: Heartbeat | null;
}

/**
 * The object store answers (reading the heartbeat is the ping: 200 or 404 both prove the store is reachable).
 * Without STORE_URL the site uses .data/store (local runs) — fine anywhere but production.
 */
export async function probeStore(isProd: boolean): Promise<StoreProbe> {
  const t0 = Date.now();
  if (!storeConfigured()) {
    const heartbeat = await getJson<Heartbeat>(HEARTBEAT_STORE_KEY, { noCache: true });
    return { ok: !isProd, detail: "not configured (local files under .data/store)", ms: Date.now() - t0, heartbeat };
  }
  const url = (process.env.STORE_URL ?? "").replace(/\/$/, "");
  try {
    const res = await fetch(`${url}/o/${HEARTBEAT_STORE_KEY}`, {
      headers: { authorization: `Bearer ${process.env.STORE_TOKEN ?? ""}` },
      cache: "no-store",
      signal: AbortSignal.timeout(6_000),
    });
    const ms = Date.now() - t0;
    if (res.status === 404) return { ok: true, detail: `${ms} ms (no heartbeat object yet)`, ms, heartbeat: null };
    if (!res.ok) return { ok: false, detail: `HTTP ${res.status}`, ms, heartbeat: null };
    const heartbeat = (await res.json().catch(() => null)) as Heartbeat | null;
    return { ok: true, detail: `${ms} ms`, ms, heartbeat };
  } catch (e) {
    return { ok: false, detail: e instanceof Error ? e.message : String(e), ms: Date.now() - t0, heartbeat: null };
  }
}

export async function probeDatabase(): Promise<Check & { ms: number }> {
  const t0 = Date.now();
  if (!hasDatabase()) return { ok: false, detail: "DATABASE_URL is not set", ms: 0 };
  try {
    await db().execute(sql`select 1`);
    const ms = Date.now() - t0;
    return { ok: true, detail: `${ms} ms`, ms };
  } catch (e) {
    return { ok: false, detail: e instanceof Error ? e.message.slice(0, 200) : String(e), ms: Date.now() - t0 };
  }
}

export interface OpenErrors {
  count: number;
  latest: { source: string; route: string | null; message: string } | null;
}

/**
 * Unresolved error groups of a failing severity (error, fatal — "warn" groups are notes: a retried email, the
 * overflow counter): how many, and the one seen last. One query over a table that retention keeps small. null when
 * the database cannot say (the database check reports that itself).
 */
export async function openErrors(): Promise<OpenErrors | null> {
  if (!hasDatabase()) return null;
  try {
    const r = await db().execute(sql`
      select (count(*) over ())::int as n, source, route, message
      from error_groups
      where resolved_at is null and severity in ('error', 'fatal')
      order by last_seen_at desc
      limit 1`);
    const row = r.rows[0] as { n?: number; source?: string; route?: string | null; message?: string } | undefined;
    if (!row) return { count: 0, latest: null };
    return { count: Number(row.n ?? 0), latest: { source: String(row.source ?? ""), route: row.route ?? null, message: String(row.message ?? "") } };
  } catch {
    return null;
  }
}

/** The latest group's summary in the health detail is cut to this many characters. */
export const ERROR_SUMMARY_MAX = 120;

/**
 * Open errors fail the check: a deployment with unresolved errors is not healthy until someone has looked at them
 * and marked them resolved in the admin console. Unknown (no answer from the database) only warns here — the database
 * check is the one that turns red for that.
 */
export function errorsCheck(open: OpenErrors | null): Check {
  if (!open) return { ok: true, warn: true, detail: "unknown" };
  if (open.count === 0) return { ok: true, detail: "0 open error groups" };
  const l = open.latest;
  const summary = l ? `[${l.source}]${l.route ? ` ${l.route}` : ""}: ${l.message}`.replace(/\s+/g, " ").trim() : "";
  const cut = summary.length > ERROR_SUMMARY_MAX ? `${summary.slice(0, ERROR_SUMMARY_MAX - 1)}…` : summary;
  return { ok: false, detail: `${open.count} open error group${open.count === 1 ? "" : "s"}${cut ? `; latest: ${cut}` : ""}` };
}

/** Build identity, the same id /api/version answers (the commit; "" in local runs). */
export function buildInfo(): { build: string | null; builtAt: string | null } {
  return { build: process.env.SITE_BUILD || null, builtAt: process.env.BUILD_AT || null };
}
