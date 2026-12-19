"use client";
/**
 * Shared state of the pricing page's client islands: the monthly / yearly choice, the person's plan, the checkout in
 * flight and which plan's change is being reviewed. The page itself stays a server component; only the toggle,
 * the prices and the buttons read this.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { Interval, PaidPlanId } from "@/lib/plans";
import type { PlanPick } from "@/lib/billing/change";
import { openSignIn } from "@/components/auth/signInState";
import { track } from "@/lib/track";
import { postCheckout } from "./billingClient";
import { forgetBillingStatus, useBillingStatus, type BillingState } from "./useBillingStatus";
import { scrollToPlan } from "./scroll";

export interface PricingState {
  interval: Interval;
  setInterval: (i: Interval) => void;
  billing: BillingState;
  /** Start Stripe Checkout (signed out → the sign-in sheet, which comes back here and continues). */
  checkout: (pick: PlanPick, opts?: { auto?: boolean }) => Promise<void>;
  checkingOut: (PlanPick & { auto: boolean }) | null;
  checkoutError: { plan: PaidPlanId; message: string; auto: boolean } | null;
  clearCheckoutError: () => void;
  /** The paid plan whose change confirmation is open (subscribers). */
  reviewing: PaidPlanId | null;
  setReviewing: (p: PaidPlanId | null) => void;
}

const Ctx = createContext<PricingState | null>(null);

export function usePricing(): PricingState {
  const v = useContext(Ctx);
  if (!v) throw new Error("usePricing outside <PricingProvider>");
  return v;
}

/** Where the sign-in sheet sends someone who picked a plan while signed out: back here, checkout continues. */
export function pricingNext(pick: PlanPick): string {
  return `/pricing?plan=${pick.plan}&interval=${pick.interval}`;
}

export function PricingProvider({ children }: { children: ReactNode }) {
  const [interval, setInterval] = useState<Interval>("month");
  const [checkingOut, setCheckingOut] = useState<PricingState["checkingOut"]>(null);
  const [checkoutError, setCheckoutError] = useState<PricingState["checkoutError"]>(null);
  const [reviewing, setReviewing] = useState<PaidPlanId | null>(null);
  const billing = useBillingStatus();
  const { refresh } = billing;

  // Back from Stripe with the browser's back button: the page may come from the back/forward cache with the
  // button still spinning.
  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => {
      if (e.persisted) setCheckingOut(null);
    };
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, []);

  const checkout = useCallback(
    async (pick: PlanPick, opts: { auto?: boolean } = {}) => {
      const auto = Boolean(opts.auto);
      setCheckingOut({ ...pick, auto });
      setCheckoutError(null);
      const r = await postCheckout(pick);
      if (r.ok && r.url) {
        forgetBillingStatus();
        track("checkout_started", { plan: pick.plan, interval: pick.interval });
        window.location.assign(r.url); // stays pending until Stripe's page replaces this one
        return;
      }
      if (r.ok && r.redirect?.startsWith("/checkout/")) {
        // Paid a moment ago and our records had not caught up: the success page confirms it instead.
        forgetBillingStatus();
        window.location.assign(r.redirect);
        return;
      }
      setCheckingOut(null);
      if (r.ok) {
        // Already on a paid plan: the switch happens here, with its own confirmation.
        await refresh();
        setInterval(pick.interval);
        setReviewing(pick.plan);
        scrollToPlan(pick.plan);
        return;
      }
      if (r.status === 401) {
        openSignIn(pricingNext(pick));
        return;
      }
      setCheckoutError({ plan: pick.plan, message: r.message, auto });
    },
    [refresh],
  );

  const value = useMemo<PricingState>(
    () => ({
      interval,
      setInterval,
      billing,
      checkout,
      checkingOut,
      checkoutError,
      clearCheckoutError: () => setCheckoutError(null),
      reviewing,
      setReviewing,
    }),
    [interval, billing, checkout, checkingOut, checkoutError, reviewing],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
