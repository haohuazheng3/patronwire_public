import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { hasPasswordSession } from "@/lib/admin/guard";
import { Logo } from "@/components/brand/Logo";
import { LoginButton } from "./LoginButton";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Ops sign-in", robots: { index: false, follow: false } };

const ERRORS: Record<string, string> = {
  bad: "That password is not right.",
  rate: "Too many attempts from this address — wait 15 minutes.",
  unavailable: "Sign-in is paused: the attempt limiter cannot reach the database. Try again in a minute.",
  unconfigured: "ADMIN_PASSWORD or ADMIN_SESSION_SECRET is not set on this deployment.",
};

export default async function AdminLogin({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const raw = typeof sp.next === "string" ? sp.next : "";
  const next = raw.startsWith("/admin") && !raw.startsWith("/admin/login") && !raw.startsWith("//") ? raw : "/admin";
  if (await hasPasswordSession()) redirect(next);
  const error = typeof sp.error === "string" ? (ERRORS[sp.error] ?? "Could not sign in.") : null;
  return (
    <div className="mx-auto flex min-h-[70vh] w-full max-w-sm items-center px-4 py-10">
      <form method="post" action="/api/admin/login" className="pane pane-xl w-full p-6 sm:p-8">
        <Logo size={28} />
        <p className="eyebrow mt-6">Ops console</p>
        <h1 className="h2 mt-1">Maintainer sign-in</h1>
        <p className="mt-3 text-sm leading-relaxed text-ink-2">
          The password set as <code className="kbd">ADMIN_PASSWORD</code> on the deployment. The session lasts 30 days in this browser. Admin accounts listed in{" "}
          <code className="kbd">ADMIN_EMAILS</code> are let in without it once signed in.
        </p>
        <input type="hidden" name="next" value={next} />
        <label className="label mt-6" htmlFor="admin-password">
          Password
        </label>
        <input id="admin-password" className="input" type="password" name="password" autoComplete="current-password" autoFocus required />
        {error && (
          <p role="alert" className="mt-3 rounded-[var(--r-sm)] bg-bad/10 px-3 py-2 text-sm text-bad">
            {error}
          </p>
        )}
        <LoginButton />
      </form>
    </div>
  );
}
