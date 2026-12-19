/**
 * Who may use /admin: the password session (pw_admin cookie, HMAC-signed by /api/admin/login) or a signed-in Clerk
 * user whose email is in ADMIN_EMAILS.
 *
 * Three locks, each enough on its own to keep admin data in:
 *  1. the proxy lets /admin and /api/admin through only with the password cookie or a Clerk session (any account:
 *     the default Clerk token carries no email claim, so the email check cannot happen there);
 *  2. every (panel) page and the panel layout call requireAdmin() — not the layout alone: an RSC request that claims
 *     the client already has a segment makes Next skip that segment's layout and render only the page below it;
 *  3. every query and action in lib/admin (queries.ts, actions.ts, errorDrain via queries) calls assertAdmin() before
 *     touching the database, so admin data cannot be produced without an admin, whatever renders it.
 * adminWho() is memoized per request (React cache), so the three checks cost one cookie read and one Clerk lookup.
 */
import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { env } from "@/lib/env";
import { isAdminEmail, sessionUser } from "@/lib/auth";
import { ADMIN_COOKIE, verifyAdminToken } from "./session";
import { NO_STORE } from "./http";

export type AdminVia = "password" | "clerk";
export interface AdminWho {
  via: AdminVia;
  email: string | null;
}

export async function hasPasswordSession(): Promise<boolean> {
  const jar = await cookies();
  return verifyAdminToken(jar.get(ADMIN_COOKIE)?.value, env.adminSessionSecret());
}

export const adminWho = cache(async function adminWho(): Promise<AdminWho | null> {
  if (await hasPasswordSession()) return { via: "password", email: null };
  const u = await sessionUser().catch(() => null);
  if (u && isAdminEmail(u.email)) return { via: "clerk", email: u.email };
  return null;
});

/** Thrown by assertAdmin: a data-layer refusal (pages redirect earlier through requireAdmin). */
export class AdminAuthError extends Error {
  readonly status = 401;
  constructor() {
    super("admin session required");
    this.name = "AdminAuthError";
  }
}

/** The data-layer lock: every admin query and action starts with it. Throws unless the caller is an admin. */
export async function assertAdmin(): Promise<AdminWho> {
  const who = await adminWho();
  if (!who) throw new AdminAuthError();
  return who;
}

/** Admin pages: anyone else goes to the sign-in form, coming back to `next` afterwards. */
export async function requireAdmin(next = "/admin"): Promise<AdminWho> {
  const who = await adminWho();
  if (!who) redirect(`/admin/login?next=${encodeURIComponent(next)}`);
  return who;
}

/** Admin API routes: null when allowed, else the 401 to return. */
export async function adminApiGuard(): Promise<{ who: AdminWho; denied: null } | { who: null; denied: Response }> {
  const who = await adminWho();
  if (who) return { who, denied: null };
  return { who: null, denied: Response.json({ error: "unauthorized" }, { status: 401, headers: NO_STORE }) };
}

/** A label for ops_log: who did it. */
export function actor(who: AdminWho): string {
  return who.via === "clerk" ? `clerk:${who.email ?? "?"}` : "password";
}
