import { bufferError } from "@/lib/admin/errorBuffer";
import { clientIp } from "@/lib/rate-limit";
import { CLIENT_ERROR_MAX_BODY, MemoryLimiter, parseClientError, routeOf, sameOrigin } from "@/lib/admin/clientErrors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Per function instance: 10 reports per IP per 10 minutes, 120 in all (repeats of one error are only counted). */
const perIp = new MemoryLimiter(10, 10 * 60_000);
const perInstance = new MemoryLimiter(120, 10 * 60_000, 1);

/**
 * POST /api/errors {message, stack?, url?, kind?, digest?} → 204, always (a reporter must never get an error to
 * report). Browser errors from app/error.tsx, app/global-error.tsx and client code land in the error inbox as source
 * "client", grouped by message and the page's first path segment. Same-origin only, size-capped, rate-limited, noise
 * dropped. Anyone can call this (Origin is just a header), so it never writes Neon: reports are counted in memory and
 * reach the object store at most once per few minutes per instance (lib/admin/errorBuffer.ts); the daily cycle or an
 * admin visit folds them into error_groups.
 */
export async function POST(req: Request) {
  const done = new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  if (!sameOrigin(req.headers.get("origin"), req.headers.get("referer"), req.headers.get("x-forwarded-host") ?? req.headers.get("host"))) return done;
  if (Number(req.headers.get("content-length") ?? 0) > CLIENT_ERROR_MAX_BODY) return done;
  const ip = clientIp(req);
  if (!perIp.allow(ip) || !perInstance.allow("all")) return done;
  let body: unknown;
  try {
    const text = await req.text();
    if (text.length > CLIENT_ERROR_MAX_BODY) return done;
    body = JSON.parse(text);
  } catch {
    return done;
  }
  const report = parseClientError(body);
  if (!report) return done;
  const route = routeOf(report.url);
  await bufferError({
    source: "client",
    message: report.message,
    sample: { stack: report.stack, url: report.url, kind: report.kind, digest: report.digest, ua: (req.headers.get("user-agent") ?? "").slice(0, 200) },
    route,
  });
  return done;
}
