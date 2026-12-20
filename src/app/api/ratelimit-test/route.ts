import { clientIp, memoryAllow, memoryRetryAfterSec } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 5 requests per IP per minute, then 429 until the minute is over. */
const SELF_TEST_LIMIT = 5;
const SELF_TEST_WINDOW_MS = 60_000;

const NO_STORE = { "cache-control": "no-store" };

/**
 * GET /api/ratelimit-test — a self-check for the rate limiter: call it six times within a minute from one address
 * and the sixth answers 429 with Retry-After. It exists so the limiter can be verified from outside without
 * submitting a real form.
 *
 * Open to anyone, so it uses the in-memory gate only (lib/rate-limit.ts memoryAllow): no database, no object store,
 * nothing written anywhere. The count lives in one server instance — requests that land on different instances are
 * counted apart, so a quick burst (which stays on one warm instance) is the reliable way to see the 429.
 */
export function GET(req: Request) {
  const key = `ratelimit-test:${clientIp(req)}`;
  const about = { endpoint: "rate limit self-test", limit: SELF_TEST_LIMIT, windowSeconds: SELF_TEST_WINDOW_MS / 1000 };
  if (memoryAllow(key, SELF_TEST_LIMIT, SELF_TEST_WINDOW_MS)) {
    return Response.json({ ok: true, ...about, detail: `Rate limit self-test: ${SELF_TEST_LIMIT} requests per minute per IP are answered 200, the next ones 429.` }, { headers: NO_STORE });
  }
  const retryAfter = memoryRetryAfterSec(key, SELF_TEST_LIMIT, SELF_TEST_WINDOW_MS);
  return Response.json(
    { error: "rate_limited", ...about, retryAfter, detail: `Rate limit self-test: more than ${SELF_TEST_LIMIT} requests in a minute from this address. Try again in ${retryAfter} s.` },
    { status: 429, headers: { ...NO_STORE, "retry-after": String(retryAfter) } },
  );
}
