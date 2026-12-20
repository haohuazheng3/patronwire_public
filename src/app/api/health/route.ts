import { env, bearerOk } from "@/lib/env";
import { ADMIN_COOKIE, verifyAdminToken } from "@/lib/admin/session";
import {
  REQUIRED_ENV,
  buildInfo,
  cycleStates,
  cyclesCheck,
  errorsCheck,
  missingEnv,
  missingRecommended,
  openErrors,
  probeDatabase,
  probeStore,
  stripeCheck,
  type Check,
} from "@/lib/admin/health";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const NO_STORE = { "cache-control": "no-store" };

/**
 * GET /api/health — shallow (default): config names + Stripe mode + object store + build id. No database: every
 * external probe (the Cloudflare mail worker, uptime monitors) calls this, and a query would wake Neon each time.
 * `checks.stripe.detail` is "live" | "test" | "not configured", read off the key's prefix; in production anything
 * but "live" fails the check (a sandbox key there means nobody can pay).
 *
 * GET /api/health?deep=1 — also the database ping, each cycle's heartbeat age against its limit, the open errors,
 * and a warning for recommended variables that are missing (UNSUBSCRIBE_SECRET: no one-click unsubscribe).
 * An unresolved error group of severity error/fatal fails `checks.errors` (count + the latest one's summary), so the
 * probe turns red until someone has looked at it and resolved it in the admin console.
 * Deep mode wakes Neon, so it is not open to the public (public traffic never touches the database): it needs
 * `Authorization: Bearer $CRON_SECRET` (GitHub Actions health.yml) or the admin session cookie. Otherwise 401.
 *
 * 200 when every check passes, 503 otherwise, with the reason. Env values are never shown — only missing names.
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const deep = url.searchParams.get("deep") === "1";
  if (deep && !(bearerOk(req, env.cronSecret()) || (await adminCookieOk(req)))) {
    return Response.json({ ok: false, error: "unauthorized", detail: "deep=1 needs Authorization: Bearer <CRON_SECRET> or an admin session" }, { status: 401, headers: NO_STORE });
  }

  const checks: Record<string, Check> = {};
  const missing = missingEnv(REQUIRED_ENV);
  checks.config = { ok: missing.length === 0, detail: missing.length ? `missing: ${missing.join(", ")}` : `${REQUIRED_ENV.length} required variables set` };
  checks.stripe = stripeCheck(env.isProd());

  const store = await probeStore(env.isProd());
  checks.store = { ok: store.ok, detail: store.detail };

  const cycles = cycleStates(store.heartbeat);
  if (deep) {
    const [database, errors] = await Promise.all([probeDatabase(), openErrors()]);
    checks.database = { ok: database.ok, detail: database.detail };
    checks.cycles = cyclesCheck(cycles);
    checks.errors = errorsCheck(errors);
    const soft = missingRecommended();
    checks.recommended = { ok: true, warn: soft.length > 0, detail: soft.length ? soft.map((m) => `${m.name} not set: ${m.effect}`).join("; ") : "recommended variables set" };
  }

  const ok = Object.values(checks).every((c) => c.ok);
  return Response.json(
    {
      ok,
      service: "patronwire",
      mode: deep ? "deep" : "shallow",
      env: process.env.VERCEL_ENV ?? "local",
      site: env.siteUrl(),
      ...buildInfo(),
      checks,
      // Heartbeat ages come from the object store: informational in shallow mode, part of the verdict in deep mode.
      cycles: cycles.map((c) => ({ cycle: c.cycle, at: c.at, ageMin: c.ageMin, limitMin: c.limitMin, state: c.state })),
      at: new Date().toISOString(),
    },
    { status: ok ? 200 : 503, headers: NO_STORE },
  );
}

async function adminCookieOk(req: Request): Promise<boolean> {
  const raw = req.headers.get("cookie") ?? "";
  const m = raw.match(new RegExp(`(?:^|;\\s*)${ADMIN_COOKIE}=([^;]+)`));
  return m ? verifyAdminToken(decodeURIComponent(m[1]), env.adminSessionSecret()) : false;
}
