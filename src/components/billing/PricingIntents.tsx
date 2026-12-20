"use client";
/**
 * What the pricing URL asks for, handled on the client so /pricing stays a static page:
 *  - ?plan=pro&interval=year (where the sign-in sheet returns someone who picked a plan signed out): signed in,
 *    checkout continues by itself — or, for someone who already pays, the change review opens on that plan.
 *  - ?canceled=1 (Stripe's cancel_url): says nothing was charged.
 * These parameters are dropped once handled, so a reload does not repeat them. ?promo=CODE is not one of them: it
 * stays in the address for as long as the person is on the page, and every checkout request reads it from there
 * (PricingContext).
 */
import { Suspense, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { isPaidPlan, PLANS } from "@/lib/plans";
import { isInterval } from "@/lib/billing/core";
import { intervalWord } from "@/lib/billing/change";
import { usePricing } from "./PricingContext";
import { scrollToPlan } from "./scroll";

export function PricingIntents() {
  return (
    <Suspense fallback={null}>
      <Intents />
    </Suspense>
  );
}

function strip(keys: string[]) {
  const u = new URL(window.location.href);
  let changed = false;
  for (const k of keys) if (u.searchParams.has(k)) { u.searchParams.delete(k); changed = true; }
  if (changed) window.history.replaceState(null, "", `${u.pathname}${u.search}${u.hash}`);
}

function Intents() {
  const params = useSearchParams();
  const { billing, checkout, checkingOut, checkoutError, clearCheckoutError, setInterval, setReviewing } = usePricing();
  const [canceled, setCanceled] = useState(false);
  const acted = useRef<string | null>(null);

  const plan = params.get("plan");
  const interval = params.get("interval");
  const sheetOpen = params.get("signin") === "1";

  useEffect(() => {
    if (params.get("canceled") !== "1") return;
    const t = window.setTimeout(() => {
      setCanceled(true);
      strip(["canceled"]);
    }, 0);
    return () => window.clearTimeout(t);
  }, [params]);

  useEffect(() => {
    if (!isPaidPlan(plan) || !isInterval(interval) || sheetOpen) return;
    const key = `${plan}/${interval}`;
    if (billing.signedIn === null) return; // Clerk still loading
    const t = window.setTimeout(() => {
      setInterval(interval);
      if (billing.signedIn === false || acted.current === key) return; // signed out: the buttons take it from here
      if (!billing.ready) return; // wait for the plan
      acted.current = key;
      strip(["plan", "interval"]);
      if (billing.status?.subscription) {
        setReviewing(plan);
        scrollToPlan(plan);
      } else {
        void checkout({ plan, interval }, { auto: true });
      }
    }, 0);
    return () => window.clearTimeout(t);
  }, [plan, interval, sheetOpen, billing.signedIn, billing.ready, billing.status, checkout, setInterval, setReviewing]);

  const autoErr = checkoutError?.auto ? checkoutError : null;
  const autoPending = checkingOut?.auto ? checkingOut : null;

  return (
    <>
      {canceled && (
        <div className="pane mb-6 flex flex-wrap items-center justify-between gap-3 px-5 py-4 fade-in" role="status">
          <p className="text-sm text-ink-2">
            <span className="font-medium text-ink">Checkout canceled.</span> Nothing was charged. Pick a plan whenever you&rsquo;re ready.
          </p>
          <button type="button" className="btn btn-quiet btn-sm" onClick={() => setCanceled(false)}>
            Dismiss
          </button>
        </div>
      )}
      {(autoPending || autoErr) && (
        <div className="toast w-[min(26rem,calc(100vw-2rem))]">
          <div className="pane flex items-center gap-3 px-5 py-4 fade-in" role={autoErr ? "alert" : "status"} aria-live="polite">
            {autoPending ? (
              <>
                <span className="spinner text-accent" aria-hidden="true" />
                <p className="text-sm text-ink-2">
                  Opening secure checkout for <span className="font-medium text-ink">{PLANS[autoPending.plan].name}</span> ({intervalWord(autoPending.interval)})…
                </p>
              </>
            ) : autoErr ? (
              <>
                <p className="flex-1 text-sm text-bad">{autoErr.message}</p>
                <button type="button" className="btn btn-ghost btn-sm" onClick={clearCheckoutError}>
                  Dismiss
                </button>
              </>
            ) : null}
          </div>
        </div>
      )}
    </>
  );
}
