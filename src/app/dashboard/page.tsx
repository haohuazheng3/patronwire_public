/**
 * /dashboard — members only (src/proxy.ts sends signed-out visitors to /?signin=1&next=/dashboard). Rendered per
 * request from Neon for this one member: this is signed-in traffic, the only kind allowed to wake the database.
 */
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ensureUser } from "@/lib/auth";
import { hasDatabase } from "@/lib/db";
import { getEntitlements } from "@/lib/entitlements";
import { loadDashboard } from "@/lib/alerts/member";
import { Dashboard } from "@/components/dashboard/Dashboard";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Dashboard",
  robots: { index: false, follow: false },
};

type Search = Record<string, string | string[] | undefined>;

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;

export default async function DashboardPage({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = await searchParams;
  if (!hasDatabase()) {
    return (
      <div className="container-narrow py-16">
        <div className="pane p-8 text-center">
          <h1 className="h2">The dashboard is offline</h1>
          <p className="mt-3 text-ink-2">We can&apos;t reach our database right now. Please try again in a few minutes.</p>
        </div>
      </div>
    );
  }
  const user = await ensureUser();
  if (!user) redirect("/?signin=1&next=%2Fdashboard");
  const ent = await getEntitlements(user.id);
  const data = await loadDashboard(user.id, user.email, ent);
  const m = Number(one(sp.m));
  return (
    <Dashboard
      initial={data}
      tab={one(sp.tab)}
      focus={Number.isInteger(m) && m > 0 ? m : null}
      setup={one(sp.setup) === "1"}
      unsubscribed={one(sp.unsubscribed) === "1"}
    />
  );
}
