"use client";
/**
 * Plan: auth-billing's PlanPanel (plan in force, trial, renewal or cancellation, change plan, cancel/resume, Stripe
 * portal), then what the member uses of it, and sign out.
 * Leaving this tab after a plan change made in PlanPanel refetches the dashboard's plan (PLAN_CHANGED_EVENT), so the
 * limits on the other tabs follow the new plan even where PlanPanel does not announce the change itself.
 */
import { useEffect, useRef, useState } from "react";
import { useAuth, useClerk } from "@clerk/nextjs";
import { PLANS } from "@/lib/plans";
import { PlanPanel } from "@/components/billing/PlanPanel";
import { fetchBillingStatus } from "@/components/billing/useBillingStatus";
import { limitText } from "./format";
import { UserIcon } from "./icons";
import { clearSignedOut, forgetDeviceOnSignOut, keepSubscribed } from "@/lib/push/client";
import { PLAN_CHANGED_EVENT, useDash } from "./state";
import { useToast } from "./Toast";

export function PlanTab() {
  const { data } = useDash();
  const toast = useToast();
  const { signOut } = useClerk();
  const { userId } = useAuth();
  const [signingOut, setSigningOut] = useState(false);
  const p = data.plan;
  const info = PLANS[p.id];

  // The billing status PlanPanel refreshed after a change is the shared cached one: comparing it costs no request.
  const shownPlan = useRef(p.id);
  useEffect(() => {
    shownPlan.current = p.id;
  }, [p.id]);
  useEffect(() => {
    const shown = shownPlan;
    return () => {
      if (!userId) return;
      void fetchBillingStatus(userId).then((r) => {
        if (r && r.signedIn && r.plan !== shown.current) window.dispatchEvent(new Event(PLAN_CHANGED_EVENT));
      });
    };
  }, [userId]);

  const rows: [string, number, number | null][] = [
    ["Alert rules", p.usage.rules, p.limits.rules],
    ["Brands followed", p.usage.brandFollows, p.limits.brandFollows],
    ["Creators followed", p.usage.creatorFollows, p.limits.creatorFollows],
    ["Outlets", p.usage.outlets, p.limits.outlets],
    ["Deals", p.usage.deals, p.limits.deals],
  ];

  return (
    <div className="grid gap-4">
      {/* Plan in force, renewal, trial, change plan, cancel/resume, billing portal: auth-billing's panel. */}
      <PlanPanel className="pane-xl" />

      <section className="pane p-4 sm:p-6">
        <h3 className="h3">What you use</h3>
        <table className="table mt-3">
          <tbody>
            {rows.map(([label, used, limit]) => {
              const over = limit != null && used > limit;
              return (
                <tr key={label}>
                  <td>{label}</td>
                  <td className="text-right">
                    <span className={`num ${over ? "text-warn" : ""}`}>{limitText(used, limit)}</span>
                    {limit == null && <span className="ms-1 text-xs text-ink-3">unlimited</span>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {rows.some(([, used, limit]) => limit != null && used > limit) && (
          <p className="mt-3 text-sm text-ink-2">You have more than {info.name} includes. The oldest ones keep working; the rest are paused, not deleted, and come back when you upgrade.</p>
        )}
        <ul className="mt-5 grid gap-1.5 text-sm text-ink-2">
          {info.highlights.map((h) => <li key={h} className="flex gap-2"><span className="dot mt-1.5" aria-hidden />{h}</li>)}
        </ul>
      </section>

      <section className="pane flex flex-wrap items-center justify-between gap-3 p-4 sm:p-5">
        <div className="flex items-center gap-3">
          <span className="grid h-10 w-10 place-items-center rounded-md bg-fill-2 text-ink-2"><UserIcon /></span>
          <div>
            <div className="font-medium">{data.settings.email || "Your account"}</div>
            <div className="text-xs text-ink-3">Signed in with a one-time email code</div>
          </div>
        </div>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          disabled={signingOut}
          onClick={async () => {
            setSigningOut(true);
            // First, while the session can still say whose device this is: it stops getting this account's alerts.
            // It never throws and gives up after a moment, so it cannot keep anyone signed in.
            await forgetDeviceOnSignOut();
            try {
              await signOut({ redirectUrl: "/" });
            } catch {
              setSigningOut(false);
              toast("Couldn't sign out. Try again.", "error");
              // Still signed in: the device goes back on the account.
              clearSignedOut();
              void keepSubscribed();
            }
          }}
        >
          {signingOut && <span className="spinner" aria-hidden />}Sign out
        </button>
      </section>
    </div>
  );
}
