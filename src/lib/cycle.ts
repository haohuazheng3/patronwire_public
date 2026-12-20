/**
 * The scheduled cycles (Vercel Cron → /api/cron/*). All crons fire at minute 7 so their database work shares one
 * Neon wake window (Neon free: 100 CU-h/month; it suspends after 5 idle minutes). Order inside a cycle:
 * ingest → alerts (instant alerts go out right after detection) → publish the read model → revalidate + IndexNow.
 * A heartbeat goes to the object store (not Neon) so the watchdog can check freshness without waking the database.
 *
 * Publishing is serialised across overlapping cycles (06:07 runs hourly and daily together, possibly on different
 * instances) by a lease in the object store: two publishers would each write a manifest from their own snapshot
 * and the later one would silently drop the other's hashes. The hourly cycle waits briefly and otherwise skips its
 * publish (the next hour publishes); the daily cycle waits for the lease within its budget.
 */
import { randomUUID } from "node:crypto";
import { revalidateTag } from "next/cache";
import { runIngestCycle, type IngestCycle, type StageResult } from "@/lib/intel/run";
import { runAlertCycle, type AlertCycleResult } from "@/lib/alerts/run";
import { publishReadModel, type PublishResult } from "@/lib/readmodel/publish";
import { getJson, putJson } from "@/lib/readmodel/store";
import { recordError, errorMessage } from "@/lib/errors";
import { drainBufferedErrors } from "@/lib/admin/errorDrain";
import { runDailyOps } from "@/lib/ops/daily";
import { reconcileBilling } from "@/lib/billing/reconcile";
import { logOps } from "@/lib/ops";
import { env } from "@/lib/env";

export const HEARTBEAT_KEY = "ops/heartbeat.json";
export const PUBLISH_LEASE_KEY = "ops/publish-lease.json";

export interface PublishLease {
  owner: string;
  cycle: IngestCycle;
  until: string;
}

export interface LeaseStore {
  get: () => Promise<PublishLease | null>;
  put: (lease: PublishLease | null) => Promise<void>;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

const defaultLeaseStore: LeaseStore = {
  // Strict: a failed read must not look like "no lease" (two publishers would then overwrite each other's manifest).
  get: () => getJson<PublishLease>(PUBLISH_LEASE_KEY, { noCache: true, strict: true }),
  // Release = an expired lease (the store helpers have no conditional delete).
  put: (lease) => putJson(PUBLISH_LEASE_KEY, lease ?? { owner: "", cycle: "hourly", until: new Date(0).toISOString() }),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  now: () => Date.now(),
};

/**
 * Best-effort lease: claim when free or expired, then re-read after `settleMs` — of two racing writers only the last
 * write survives, so only one sees itself as owner. Returns the owner token, or null when not acquired by `waitUntil`.
 */
export async function acquirePublishLease(cycle: IngestCycle, opts: { ttlMs: number; waitUntil: number; settleMs?: number; pollMs?: number }, store: LeaseStore = defaultLeaseStore): Promise<string | null> {
  const owner = `${cycle}:${randomUUID()}`;
  const settle = opts.settleMs ?? 1_500;
  const poll = opts.pollMs ?? 5_000;
  for (;;) {
    const cur = await store.get();
    if (!cur || !cur.owner || Date.parse(cur.until) <= store.now()) {
      await store.put({ owner, cycle, until: new Date(store.now() + opts.ttlMs).toISOString() });
      await store.sleep(settle);
      if ((await store.get())?.owner === owner) return owner;
    }
    if (store.now() + poll > opts.waitUntil) return null;
    await store.sleep(poll);
  }
}

export async function releasePublishLease(owner: string, store: LeaseStore = defaultLeaseStore): Promise<void> {
  if ((await store.get())?.owner === owner) await store.put(null);
}

export interface Heartbeat {
  hourly?: { at: string; ok: boolean; ms: number };
  daily?: { at: string; ok: boolean; ms: number };
  weekly?: { at: string; ok: boolean; ms: number };
}

export interface CycleReport {
  cycle: IngestCycle;
  ok: boolean;
  ms: number;
  stages: StageResult[];
  alerts: AlertCycleResult | null;
  publish: PublishResult | null;
  indexNow: number;
}

/** Budget: Vercel kills the function at maxDuration (800 s); leave room to publish and write the heartbeat. */
export async function runCycle(cycle: IngestCycle, maxMs = 760_000): Promise<CycleReport> {
  const t0 = Date.now();
  const report: CycleReport = { cycle, ok: true, ms: 0, stages: [], alerts: null, publish: null, indexNow: 0 };
  if (cycle === "daily") {
    // Before ingest, so a long ingest cannot starve them: the backup of what cannot be rebuilt, the Search Console
    // pull, then billing reconciliation (the mirror against Stripe — what repairs a missed or failed webhook).
    // Each job honours its deadline, records its own failures and resumes tomorrow; a failure marks the cycle
    // "with errors" so the heartbeat and the watchdog say so. Worst case they take 3 minutes of the cycle.
    try {
      const ops = await runDailyOps({ deadline: t0 + 90_000 });
      if (!ops.ok) report.ok = false;
    } catch (e) {
      report.ok = false;
      await recordError("cron", `daily ops: ${errorMessage(e)}`, undefined, { route: "/api/cron/daily" });
    }
    try {
      const billing = await reconcileBilling({ deadline: Math.min(Date.now() + 90_000, t0 + 180_000) });
      if (billing.errors > 0) report.ok = false;
      await logOps("billing", "info", `reconciliation: ${billing.checked} checked, ${billing.repaired} repaired, ${billing.revoked} revoked, ${billing.errors} errors${billing.done ? "" : " (resumes tomorrow)"}`, { ...billing });
    } catch (e) {
      report.ok = false;
      await recordError("cron", `billing reconciliation: ${errorMessage(e)}`, undefined, { route: "/api/cron/daily" });
    }
  }
  try {
    report.stages = await runIngestCycle(cycle, { deadline: t0 + maxMs * 0.7 });
    if (report.stages.some((s) => !s.ok)) report.ok = false;
  } catch (e) {
    report.ok = false;
    await recordError("cron", `ingest ${cycle}: ${errorMessage(e)}`, undefined, { route: `/api/cron/${cycle}` });
  }
  if (cycle === "hourly") {
    try {
      report.alerts = await runAlertCycle({ deadline: t0 + maxMs * 0.82 });
    } catch (e) {
      report.ok = false;
      await recordError("cron", `alerts: ${errorMessage(e)}`, undefined, { route: "/api/cron/hourly" });
    }
    // Fold buffered browser / request errors (object store, ops/errors/pending/) into error_groups while the database
    // is awake anyway, so the admin inbox and deep health see them within the hour. A few seconds at most.
    try {
      await drainBufferedErrors({ deadline: Math.min(Date.now() + 8_000, t0 + maxMs * 0.84) });
    } catch (e) {
      console.error("[cycle] error drain failed", errorMessage(e));
    }
  }
  if (cycle !== "weekly") {
    const publishDeadline = t0 + maxMs * 0.95;
    let lease: string | null = null;
    try {
      // Hourly waits at most a minute (and never into its own publish window); daily waits while it can still publish.
      const waitUntil = cycle === "hourly" ? Math.min(Date.now() + 60_000, publishDeadline - 120_000) : publishDeadline - 120_000;
      lease = await acquirePublishLease(cycle, { ttlMs: Math.max(60_000, publishDeadline - Date.now() + 60_000), waitUntil });
      if (!lease) {
        await logOps("cron", "info", `cycle ${cycle}: publish skipped, another cycle holds the publish lease`, {});
      } else {
        report.publish = await publishReadModel({ deadline: publishDeadline, full: cycle === "daily" });
        // Deletions (hidden brands, switched-off sources) must leave the cache too, not only new writes.
        if (report.publish.written > 0 || report.publish.deleted > 0) revalidateTag("rm", "max");
        if (report.publish.errors.length) report.ok = false;
        report.indexNow = await pingIndexNow(report.publish.changedPaths);
      }
    } catch (e) {
      report.ok = false;
      await recordError("cron", `publish: ${errorMessage(e)}`, undefined, { route: `/api/cron/${cycle}` });
    } finally {
      if (lease) await releasePublishLease(lease).catch(() => undefined);
    }
  }
  report.ms = Date.now() - t0;
  try {
    // One file holds all three cycles' beats: read it strictly, because writing back "{}" after a failed read
    // would erase the other cycles' beats and make the watchdog report them as late.
    const hb = (await getJson<Heartbeat>(HEARTBEAT_KEY, { noCache: true, strict: true })) ?? {};
    hb[cycle] = { at: new Date().toISOString(), ok: report.ok, ms: report.ms };
    await putJson(HEARTBEAT_KEY, hb);
  } catch (e) {
    console.error("[cycle] heartbeat write failed", errorMessage(e));
  }
  await logOps("cron", report.ok ? "info" : "warn", `cycle ${cycle} ${report.ok ? "ok" : "with errors"} in ${Math.round(report.ms / 1000)} s`, {
    stages: report.stages.map((s) => `${s.stage}:${s.ok ? "ok" : "fail"}`).join(","),
    alerts: report.alerts as unknown as Record<string, unknown>,
    written: report.publish?.written ?? 0,
    deleted: report.publish?.deleted ?? 0,
    publishErrors: report.publish?.errors.join(",") ?? "",
  });
  return report;
}

/** IndexNow for changed public URLs (Bing, Yandex…; Google ignores it). Only when the site is indexable. */
async function pingIndexNow(paths: string[]): Promise<number> {
  const key = env.indexNowKey();
  if (!key || !env.indexable() || !env.isProd() || paths.length === 0) return 0;
  const site = env.siteUrl();
  const urlList = [...new Set(paths)].slice(0, 10_000).map((p) => new URL(p, site).toString());
  try {
    const res = await fetch("https://api.indexnow.org/indexnow", {
      method: "POST",
      headers: { "content-type": "application/json; charset=utf-8" },
      body: JSON.stringify({ host: new URL(site).host, key, keyLocation: `${site}/${key}.txt`, urlList }),
    });
    return res.ok || res.status === 202 ? urlList.length : 0;
  } catch {
    return 0;
  }
}
