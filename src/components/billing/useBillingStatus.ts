"use client";
/**
 * The signed-in person's plan (GET /api/billing/status), fetched once per page and shared by every caller
 * (four plan buttons → one request). Signed-out visitors never ask: Clerk's client state answers first.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { useAuth } from "@clerk/nextjs";
import type { BillingStatus, BillingStatusResponse } from "@/lib/billing/types";

let cache: { userId: string; p: Promise<BillingStatusResponse | null> } | null = null;

export function fetchBillingStatus(userId: string, force = false): Promise<BillingStatusResponse | null> {
  if (!force && cache && cache.userId === userId) return cache.p;
  const p = fetch("/api/billing/status", { cache: "no-store", headers: { accept: "application/json" } })
    .then(async (r) => (r.ok ? ((await r.json()) as BillingStatusResponse) : null))
    .catch(() => null);
  const entry = { userId, p };
  cache = entry;
  // A failed read is not kept: the next caller asks again.
  void p.then((v) => {
    if (v === null && cache === entry) cache = null;
  });
  return p;
}

/** After a checkout, change or cancel: the next read goes to the server. */
export function forgetBillingStatus(): void {
  cache = null;
}

export interface BillingState {
  /** Clerk and (when signed in) the status have answered. */
  ready: boolean;
  /** null while Clerk loads. */
  signedIn: boolean | null;
  status: BillingStatus | null;
  /** The status request failed (signed in, but we don't know the plan). */
  failed: boolean;
  refresh: () => Promise<BillingStatus | null>;
}

export function useBillingStatus(): BillingState {
  const { isLoaded, isSignedIn, userId } = useAuth();
  const [data, setData] = useState<{ userId: string; status: BillingStatus | null; failed: boolean } | null>(null);

  useEffect(() => {
    if (!isLoaded || !isSignedIn || !userId) return;
    let on = true;
    void fetchBillingStatus(userId).then((r) => {
      if (on) setData({ userId, status: r && r.signedIn ? r : null, failed: r === null });
    });
    return () => {
      on = false;
    };
  }, [isLoaded, isSignedIn, userId]);

  const refresh = useCallback(async () => {
    if (!userId) return null;
    const r = await fetchBillingStatus(userId, true);
    const status = r && r.signedIn ? r : null;
    setData({ userId, status, failed: r === null });
    return status;
  }, [userId]);

  const mine = data && data.userId === userId ? data : null;
  const ready = isLoaded && (!isSignedIn || Boolean(mine));
  const signedIn = isLoaded ? Boolean(isSignedIn) : null;
  const status = isSignedIn ? (mine?.status ?? null) : null;
  const failed = Boolean(isSignedIn && mine?.failed);
  return useMemo(() => ({ ready, signedIn, status, failed, refresh }), [ready, signedIn, status, failed, refresh]);
}
