"use client";
/**
 * The success page's analytics beat: one `purchase_confirmed` event per Checkout Session, the first time this
 * browser sees it confirmed (reloads and later visits to the same link do not count again). Renders nothing.
 */
import { useEffect } from "react";
import { track } from "@/lib/track";
import type { Interval, PaidPlanId } from "@/lib/plans";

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

export function PurchaseTracked({ sessionId, plan, interval }: { sessionId: string; plan: PaidPlanId; interval: Interval }) {
  useEffect(() => {
    try {
      const r = firstSighting(localStorage.getItem(KEY), sessionId);
      if (!r.first) return;
      localStorage.setItem(KEY, r.next);
      track("purchase_confirmed", { plan, interval });
    } catch {
      /* storage blocked: skip rather than count every reload */
    }
  }, [sessionId, plan, interval]);
  return null;
}
