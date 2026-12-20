import { bufferError } from "@/lib/admin/errorBuffer";
import { MemoryLimiter, routeOf } from "@/lib/admin/clientErrors";
import { CSP_REPORT_MAX_BODY, cspMessage, isOurViolation, parseCspReports } from "@/lib/admin/cspReport";
import { clientIp } from "@/lib/rate-limit";
import { env } from "@/lib/env";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Per function instance: 10 reports per IP per 10 minutes, 120 in all. One blocked resource reports once per page view. */
const perIp = new MemoryLimiter(10, 10 * 60_000);
const perInstance = new MemoryLimiter(120, 10 * 60_000, 1);

/**
 * POST /api/errors/csp: the Content-Security-Policy report-uri (next.config.ts). Always 204. Browsers send these
 * themselves, often without an Origin header, so instead of a same-origin check the report's own document URL must be
 * on this site; everything else about it (size cap, rate limit, noise filter, object-store buffer instead of Neon)
 * works like /api/errors. Parsing and filtering: lib/admin/cspReport.ts.
 */
export async function POST(req: Request) {
  const done = new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  if (Number(req.headers.get("content-length") ?? 0) > CSP_REPORT_MAX_BODY) return done;
  if (!perIp.allow(clientIp(req)) || !perInstance.allow("all")) return done;
  let body: unknown;
  try {
    const text = await req.text();
    if (text.length > CSP_REPORT_MAX_BODY) return done;
    body = JSON.parse(text);
  } catch {
    return done;
  }
  let siteHost: string;
  try {
    siteHost = new URL(env.siteUrl()).hostname;
  } catch {
    return done;
  }
  const ua = (req.headers.get("user-agent") ?? "").slice(0, 200);
  for (const v of parseCspReports(body).filter((x) => isOurViolation(x, siteHost)).slice(0, 3)) {
    await bufferError({
      source: "client",
      message: cspMessage(v),
      sample: { url: v.documentUrl, blocked: v.blocked, sourceFile: v.sourceFile, disposition: v.disposition, kind: "csp", ua },
      route: routeOf(v.documentUrl),
    });
  }
  return done;
}
