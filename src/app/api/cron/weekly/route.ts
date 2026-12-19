import { cronOk } from "@/lib/env";
import { runCycle } from "@/lib/cycle";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 800;

/** Vercel Cron (vercel.json). Bearer CRON_SECRET. */
export async function GET(req: Request) {
  if (!cronOk(req)) return Response.json({ error: "unauthorized" }, { status: 401 });
  const report = await runCycle("weekly");
  return Response.json(report, { status: report.ok ? 200 : 500, headers: { "cache-control": "no-store" } });
}
