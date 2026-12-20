"use client";
/** Browser calls to the billing API, each returning what the button should do next (never throws). */
import type { PlanPick } from "@/lib/billing/change";
import type { BillingErrorBody } from "@/lib/billing/types";

export type ApiResult<T> = ({ ok: true } & T) | { ok: false; status: number; error: string; message: string; url?: string | null; detail?: string };

const OFFLINE = "Can't reach PatronWire. Check your connection and try again.";

async function post<T>(path: string, body: unknown, fallback: string): Promise<ApiResult<T>> {
  let res: Response;
  try {
    res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) });
  } catch {
    return { ok: false, status: 0, error: "offline", message: OFFLINE };
  }
  const j = (await res.json().catch(() => ({}))) as Partial<BillingErrorBody> & Record<string, unknown>;
  if (res.ok && !j.error) return { ok: true, ...(j as T) };
  return {
    ok: false,
    status: res.status,
    error: typeof j.error === "string" ? j.error : "failed",
    message: typeof j.message === "string" ? j.message : res.status === 401 ? "Sign in first." : fallback,
    url: typeof j.url === "string" ? j.url : null,
    detail: typeof j.detail === "string" ? j.detail : undefined,
  };
}

/** `promo` is the code the pricing link carried, sent as it is; the server applies it only if the site lists it. */
export function postCheckout(pick: PlanPick, promo?: string | null) {
  return post<{ url: string | null; redirect?: string }>("/api/billing/checkout", promo ? { ...pick, promo } : pick, "Checkout didn't open. Try again in a minute.");
}

export function postChange(pick: PlanPick) {
  return post<{ effective: "now" | "period_end"; startsAt?: string | null }>("/api/billing/change", pick, "The plan didn't change. Try again in a minute.");
}

export function postPortal(returnTo?: string) {
  return post<{ url: string }>("/api/billing/portal", returnTo ? { returnTo } : {}, "Billing didn't open. Try again in a minute.");
}

export function postCancel(action: "cancel" | "resume") {
  return post<{ cancelAtPeriodEnd: boolean; endsAt: string | null }>("/api/billing/cancel", { action }, "Nothing changed. Try again in a minute.");
}
