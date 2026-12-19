import { auth, currentUser } from "@clerk/nextjs/server";
import { cookies } from "next/headers";
import { db, schema } from "./db";
import { env } from "./env";
import { ADMIN_COOKIE, verifyAdminToken } from "./admin/session";
import { REVERSE_TRIAL_DAYS } from "./plans";

export interface SessionUser {
  id: string;
  email: string;
}

/** Signed-in user (Clerk) or null. Does not touch the database. */
export async function sessionUser(): Promise<SessionUser | null> {
  const { userId } = await auth();
  if (!userId) return null;
  let u: Awaited<ReturnType<typeof currentUser>>;
  try {
    u = await currentUser();
  } catch (e) {
    // Account just deleted: the session token outlives the user for up to a minute.
    if ((e as { status?: number }).status === 404) return null;
    throw e;
  }
  const email = u?.primaryEmailAddress?.emailAddress ?? u?.emailAddresses?.[0]?.emailAddress ?? "";
  return { id: userId, email: email.toLowerCase() };
}

export { REVERSE_TRIAL_DAYS };

/**
 * Signed-in user, mirrored into `users` (idempotent). Use in route handlers and member pages. A new account gets
 * the reverse trial: Pro for REVERSE_TRIAL_DAYS, no card, then back to Free (lib/entitlements.ts reads it).
 */
export async function ensureUser(): Promise<SessionUser | null> {
  const u = await sessionUser();
  if (!u) return null;
  const now = new Date();
  await db()
    .insert(schema.users)
    .values({ id: u.id, email: u.email, lastSeenAt: now, trialEndsAt: new Date(now.getTime() + REVERSE_TRIAL_DAYS * 86_400_000) })
    .onConflictDoUpdate({ target: schema.users.id, set: { email: u.email, lastSeenAt: now } });
  return u;
}

export function isAdminEmail(email: string | null | undefined): boolean {
  return Boolean(email) && env.adminEmails().includes(String(email).toLowerCase());
}

/** Admin = the password session cookie, or a signed-in Clerk user whose email is in ADMIN_EMAILS. */
export async function isAdmin(): Promise<boolean> {
  const jar = await cookies();
  if (await verifyAdminToken(jar.get(ADMIN_COOKIE)?.value, env.adminSessionSecret())) return true;
  const u = await sessionUser().catch(() => null);
  return isAdminEmail(u?.email);
}

/** JSON 401 for API routes. */
export function unauthorized(): Response {
  return Response.json({ error: "unauthorized" }, { status: 401, headers: { "cache-control": "private, no-store" } });
}
