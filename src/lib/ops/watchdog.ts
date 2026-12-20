/**
 * What the hourly watchdog (/api/cron/watchdog) complains about, as a pure function of one object-store probe.
 *
 * The heartbeat lives in the object store, and "the store did not answer" must not read as "no heartbeat yet":
 * that would report all clear exactly when the store — which every public page depends on — is down. So an
 * unreachable store is the first problem reported, and only a store that answered is asked how old each cycle is.
 *
 * Each problem has a stable key (what is wrong, not the wording): the wording carries ages and timestamps that change
 * every hour, and "the same problem at most once per WATCHDOG_REPEAT_MS" has to survive that.
 */
import type { Heartbeat } from "@/lib/cycle";
import { CYCLE_LIMITS_MIN, type CycleName } from "@/lib/admin/health";

export const WATCHDOG_ALERTED_KEY = "ops/watchdog-alerted.json";
/** The same set of problems is emailed at most once per this window. */
export const WATCHDOG_REPEAT_MS = 6 * 3_600_000;

export interface StoreAnswer {
  ok: boolean;
  detail?: string;
  heartbeat: Heartbeat | null;
}

export interface WatchdogProblem {
  /** Stable identity, e.g. "store", "late:hourly", "failed:daily". */
  key: string;
  text: string;
}

export function watchdogProblems(store: StoreAnswer, now = Date.now()): WatchdogProblem[] {
  if (!store.ok) {
    return [{ key: "store", text: `object store unreachable (${store.detail ?? "no detail"}): cycle freshness unknown, and public pages cannot refresh` }];
  }
  const problems: WatchdogProblem[] = [];
  for (const cycle of Object.keys(CYCLE_LIMITS_MIN) as CycleName[]) {
    const limit = CYCLE_LIMITS_MIN[cycle];
    const h = store.heartbeat?.[cycle];
    if (!h) continue; // never ran yet (fresh deployment)
    const ageMin = (now - Date.parse(h.at)) / 60_000;
    // An unreadable timestamp is NaN, and NaN > limit is false: it has to count as late, not as fresh.
    if (!Number.isFinite(ageMin)) problems.push({ key: `late:${cycle}`, text: `${cycle} cycle last ran at an unreadable time (limit ${limit} min)` });
    else if (ageMin > limit) problems.push({ key: `late:${cycle}`, text: `${cycle} cycle last ran ${Math.round(ageMin)} min ago (limit ${limit})` });
    else if (!h.ok) problems.push({ key: `failed:${cycle}`, text: `${cycle} cycle finished with errors at ${h.at}` });
  }
  return problems;
}

/** The record key for a set of problems. */
export function alertKey(problems: readonly WatchdogProblem[]): string {
  return problems
    .map((p) => p.key)
    .sort()
    .join("|");
}

/** Whether `key` is due for an email given when it was last sent. */
export function shouldAlert(alerted: Record<string, string>, key: string, now = Date.now()): boolean {
  const last = Date.parse(alerted[key] ?? "");
  return !Number.isFinite(last) || now - last > WATCHDOG_REPEAT_MS;
}

/**
 * The record after sending `key`: entries older than the repeat window are dropped (they no longer hold anything
 * back, so the file stays a handful of keys).
 */
export function rememberAlert(alerted: Record<string, string>, key: string, now = Date.now()): Record<string, string> {
  const kept = Object.entries(alerted).filter(([, at]) => {
    const t = Date.parse(at);
    return Number.isFinite(t) && now - t <= WATCHDOG_REPEAT_MS;
  });
  return { ...Object.fromEntries(kept), [key]: new Date(now).toISOString() };
}
