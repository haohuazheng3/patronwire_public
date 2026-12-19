import { cronOk } from "@/lib/env";
import { getJson, putJson } from "@/lib/readmodel/store";
import { HEARTBEAT_KEY, type Heartbeat } from "@/lib/cycle";
import { notifyOwner } from "@/lib/mail/send";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const LIMITS_MIN = { hourly: 150, daily: 26 * 60, weekly: 8 * 24 * 60 } as const;
const ALERTED_KEY = "ops/watchdog-alerted.json";

/**
 * Freshness check from the object store only (never wakes Neon). Emails the owner when a cycle is late or failed,
 * at most once per 6 hours per problem.
 */
export async function GET(req: Request) {
  if (!cronOk(req)) return Response.json({ error: "unauthorized" }, { status: 401 });
  const hb = (await getJson<Heartbeat>(HEARTBEAT_KEY, { noCache: true })) ?? {};
  const now = Date.now();
  const problems: string[] = [];
  for (const [cycle, limit] of Object.entries(LIMITS_MIN) as [keyof Heartbeat, number][]) {
    const h = hb[cycle];
    if (!h) continue; // never ran yet (fresh deployment)
    const ageMin = (now - Date.parse(h.at)) / 60_000;
    if (ageMin > limit) problems.push(`${cycle} cycle last ran ${Math.round(ageMin)} min ago (limit ${limit})`);
    else if (!h.ok) problems.push(`${cycle} cycle finished with errors at ${h.at}`);
  }
  if (problems.length) {
    const alerted = (await getJson<Record<string, string>>(ALERTED_KEY, { noCache: true })) ?? {};
    const key = problems.join("|");
    if (!alerted[key] || now - Date.parse(alerted[key]) > 6 * 3600_000) {
      await notifyOwner("Pipeline watchdog", `${problems.join("\n")}\n\nAdmin: https://patronwire.com/admin`);
      alerted[key] = new Date().toISOString();
      await putJson(ALERTED_KEY, alerted);
    }
  }
  return Response.json({ ok: problems.length === 0, problems, heartbeat: hb }, { headers: { "cache-control": "no-store" } });
}
