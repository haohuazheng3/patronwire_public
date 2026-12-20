"use client";
/**
 * Shared state of the pricing page's client islands: the monthly / yearly choice, the person's plan, the checkout in
 * flight, which plan's change is being reviewed and the promotion code the link carried (?promo=CODE). The page
 * itself stays a server component; only the toggle, the prices and the buttons read this.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import type { Interval, PaidPlanId } from "@/lib/plans";
import type { PlanPick } from "@/lib/billing/change";
import { openSignIn, safeNext } from "@/components/auth/signInState";
import { track } from "@/lib/track";
import { postCheckout } from "./billingClient";
import { forgetBillingStatus, useBillingStatus, type BillingState } from "./useBillingStatus";
import { scrollToPlan } from "./scroll";
import { pricingNext, promoFromSearch } from "./promo";
import { createGate } from "./singleFlight";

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
  /** The promotion code in the page's address (?promo=CODE), passed on to checkout as it is; null on the server. */
  promo: string | null;
}

const Ctx = createContext<PricingState | null>(null);

export function usePricing(): PricingState {
  const v = useContext(Ctx);
  if (!v) throw new Error("usePricing outside <PricingProvider>");
  return v;
}

// The address only changes under this page through history calls that keep ?promo, so no event is needed to stay
// current: the value is read again on every render.
const subscribeToNothing = () => () => {};
const promoInAddress = () => promoFromSearch(window.location.search);
const noPromo = () => null;

export function PricingProvider({ children }: { children: ReactNode }) {
  const [interval, setInterval] = useState<Interval>("month");
  const [checkingOut, setCheckingOut] = useState<PricingState["checkingOut"]>(null);
  const [checkoutError, setCheckoutError] = useState<PricingState["checkoutError"]>(null);
  const [reviewing, setReviewing] = useState<PaidPlanId | null>(null);
  const billing = useBillingStatus();
  const { refresh } = billing;
  const promo = useSyncExternalStore(subscribeToNothing, promoInAddress, noPromo);
  // One checkout request at a time, however fast the taps come (singleFlight.ts). The server would answer a second
  // identical request with the same Stripe session (idempotency key); this keeps it from being sent at all.
  const [gate] = useState(createGate);

  // Back from Stripe with the browser's back button: the page may come from the back/forward cache with the
  // button still spinning.
  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => {
      if (!e.persisted) return;
      gate.leave();
      setCheckingOut(null);
    };
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, [gate]);

  const checkout = useCallback(
    async (pick: PlanPick, opts: { auto?: boolean } = {}) => {
      if (!gate.enter()) return;
      const auto = Boolean(opts.auto);
      // Read when the request is made, not when this callback was built: the address is the source.
      const code = promoFromSearch(window.location.search);
      setCheckingOut({ ...pick, auto });
      setCheckoutError(null);
      const r = await postCheckout(pick, code);
      if (r.ok && r.url) {
        forgetBillingStatus();
        track("checkout_started", { plan: pick.plan, interval: pick.interval });
        window.location.assign(r.url); // stays pending, and the gate held, until Stripe's page replaces this one
        return;
      }
      const onward = r.ok ? safeNext(r.redirect) : null;
      if (onward?.startsWith("/checkout/")) {
        // Paid a moment ago and our records had not caught up: the success page confirms it instead.
        forgetBillingStatus();
        window.location.assign(onward);
        return;
      }
      gate.leave();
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
        openSignIn(pricingNext(pick, code));
        return;
      }
      setCheckoutError({ plan: pick.plan, message: r.message, auto });
    },
    [refresh, gate],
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
      promo,
    }),
    [interval, billing, checkout, checkingOut, checkoutError, reviewing, promo],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
