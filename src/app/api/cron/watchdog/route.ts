import { cronOk, env } from "@/lib/env";
import { getJson, putJson } from "@/lib/readmodel/store";
import { probeStore } from "@/lib/admin/health";
import { notifyOwner } from "@/lib/mail/send";
import { WATCHDOG_ALERTED_KEY, alertKey, rememberAlert, shouldAlert, watchdogProblems } from "@/lib/ops/watchdog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * Freshness check from the object store only (never wakes Neon). Emails the owner when a cycle is late or failed,
 * or when the store itself does not answer, at most once per 6 hours for the same set of problems.
 *
 * The heartbeat is read with a probe that tells "missing" from "unreachable" (lib/admin/health.ts probeStore); the
 * store's JSON reader answers null for both. While the store is down the "already told" record cannot be read or
 * written either, so the notice repeats every hour until it is back — the right volume for an outage of the store.
 */
export async function GET(req: Request) {
  if (!cronOk(req)) return Response.json({ error: "unauthorized" }, { status: 401 });
  const store = await probeStore(env.isProd());
  const now = Date.now();
  const problems = watchdogProblems(store, now);
  if (problems.length) {
    const alerted = (await getJson<Record<string, string>>(WATCHDOG_ALERTED_KEY, { noCache: true }).catch(() => null)) ?? {};
    const key = alertKey(problems);
    if (shouldAlert(alerted, key, now)) {
      await notifyOwner("Pipeline watchdog", `${problems.map((p) => p.text).join("\n")}\n\nAdmin: ${env.siteUrl()}/admin`);
      await putJson(WATCHDOG_ALERTED_KEY, rememberAlert(alerted, key, now)).catch((e) => console.error("[watchdog] could not record the notice", e instanceof Error ? e.message : e));
    }
  }
  return Response.json({ ok: problems.length === 0, problems: problems.map((p) => p.text), heartbeat: store.heartbeat ?? {} }, { headers: { "cache-control": "no-store" } });
}
