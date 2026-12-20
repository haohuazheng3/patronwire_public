import { NextResponse } from "next/server";
import { env } from "@/lib/env";
import { rateLimitStrict, clientIp } from "@/lib/rate-limit";
import { ADMIN_COOKIE, ADMIN_TTL_SEC, safeEqualStr, signAdminToken } from "@/lib/admin/session";
import { logOps } from "@/lib/ops";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function nextPath(v: FormDataEntryValue | null): string {
  const s = typeof v === "string" ? v : "";
  return s.startsWith("/admin") && !s.startsWith("//") && !s.startsWith("/admin/login") && !/[\r\n\\]/.test(s) ? s : "/admin";
}

/**
 * Password form → signed session cookie (pw_admin = exp.HMAC(ADMIN_SESSION_SECRET), 30 days, HttpOnly).
 * 10 attempts per IP per 15 minutes (the Postgres count is the authoritative one across instances; the in-memory
 * gate in lib/rate-limit.ts refuses repeat attempts before they reach the database); the password is compared in
 * constant time; failures are logged with the IP.
 */
export async function POST(req: Request) {
  const form = await req.formData().catch(() => null);
  const next = nextPath(form?.get("next") ?? null);
  const fail = (code: string) =>
    NextResponse.redirect(new URL(`/admin/login?error=${code}&next=${encodeURIComponent(next)}`, req.url), { status: 303, headers: { "cache-control": "no-store" } });
  const ip = clientIp(req);
  // Fails closed: when the shared count is unavailable, password guesses are refused, not left to the per-instance gate.
  const gate = await rateLimitStrict(`admin-login:${ip}`, 10, 15 * 60 * 1000);
  if (gate === "unavailable") return fail("unavailable");
  if (gate === "limited") return fail("rate");
  const raw = form?.get("password");
  const password = typeof raw === "string" ? raw : "";
  const expected = env.adminPassword();
  const secret = env.adminSessionSecret();
  if (!expected || !secret) return fail("unconfigured");
  if (!safeEqualStr(password, expected)) {
    await logOps("web", "warn", "admin login failed", { ip });
    return fail("bad");
  }
  const token = await signAdminToken(secret);
  await logOps("web", "info", "admin login", { ip });
  const res = NextResponse.redirect(new URL(next, req.url), { status: 303, headers: { "cache-control": "no-store" } });
  res.cookies.set(ADMIN_COOKIE, token, { httpOnly: true, sameSite: "lax", secure: env.isProd() || req.url.startsWith("https://"), path: "/", maxAge: ADMIN_TTL_SEC });
  return res;
}
