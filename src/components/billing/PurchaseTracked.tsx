"use client";
/**
 * The success page's analytics beat, once per Checkout Session: the first time this browser sees the session
 * confirmed (reloads and later visits to the same link do not count again). Renders nothing.
 *
 * Two events, in the names FlowGlance counts as revenue and delivery:
 *   purchase { amount, currency, item, id }   amount in integer cents, exactly what Stripe says the session charged
 *                                             (0 under a 100%-off code); id is the Checkout Session id
 *   unlock                                    the plan is in force
 * This component is only rendered by the branch of the success page that shows the plan as unlocked, after the
 * server has verified the session with Stripe; every figure comes from that verification, none from the address.
 */
import { useEffect } from "react";
import { track } from "@/lib/track";

const KEY = "pw_purchases";
const KEEP = 20;

/** Records the session id; true the first time it is seen. Pure over the stored list, for tests. */
export function firstSighting(stored: string | null, sessionId: string): { first: boolean; next: string } {
  let seen: string[] = [];
  try {
    const parsed: unknown = stored ? JSON.parse(stored) : [];
    if (Array.isArray(parsed)) seen = parsed.filter((v): v is string => typeof v === "string");
  } catch {
    /* unreadable: start over */
  }
  if (seen.includes(sessionId)) return { first: false, next: JSON.stringify(seen) };
  return { first: true, next: JSON.stringify([...seen, sessionId].slice(-KEEP)) };
}

/** What the verified session charged (lib/billing/checkout.ts purchaseFacts). */
export interface Purchase {
  amount: number;
  currency: string;
  item: string;
}

export type TrackCall = [event: string, props?: Record<string, unknown>];

/**
 * The analytics calls for a confirmed session, in order. Without a usable amount (`purchase` null) no revenue is
 * reported — a guessed figure would be worse than none — but the unlock still is. Pure, for tests.
 */
export function purchaseEvents(sessionId: string, purchase: Purchase | null): TrackCall[] {
  const calls: TrackCall[] = [];
  if (purchase && Number.isInteger(purchase.amount) && purchase.amount >= 0) {
    calls.push(["purchase", { amount: purchase.amount, currency: purchase.currency.toLowerCase(), item: purchase.item, id: sessionId }]);
  }
  calls.push(["unlock"]);
  return calls;
}

export function PurchaseTracked({ sessionId, purchase }: { sessionId: string; purchase: Purchase | null }) {
  const amount = purchase?.amount ?? null;
  const currency = purchase?.currency ?? null;
  const item = purchase?.item ?? null;
  useEffect(() => {
    try {
      const r = firstSighting(localStorage.getItem(KEY), sessionId);
      if (!r.first) return;
      localStorage.setItem(KEY, r.next);
      const bought = amount !== null && currency !== null && item !== null ? { amount, currency, item } : null;
      for (const [event, props] of purchaseEvents(sessionId, bought)) track(event, props);
    } catch {
      /* storage blocked: skip rather than count every reload */
    }
  }, [sessionId, amount, currency, item]);
  return null;
}
