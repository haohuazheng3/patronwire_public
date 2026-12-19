"use client";
/**
 * fetch for the member APIs: JSON in and out, and every failure turned into one sentence a person can act on
 * (docs/contracts.md: 401 unauthorized, 402 limit, 400 bad_request).
 */
import { PLANS, type PlanId } from "@/lib/plans";

export type ApiResult<T> = { ok: true; status: number; data: T } | { ok: false; status: number; message: string; data: Record<string, unknown> | null };

function describe(status: number, j: Record<string, unknown> | null): string {
  if (status === 0) return "You appear to be offline. Check your connection and try again.";
  if (status === 401) return "Your session ended. Sign in again to continue.";
  if (status === 402 && j) {
    const plan = PLANS[(j.plan as PlanId) ?? "free"]?.name ?? "your plan";
    return `That's the limit on ${plan} (${j.used}/${j.limit}). Upgrade for more.`;
  }
  if (status === 429) return "Too many changes in a short time. Wait a minute and try again.";
  if (typeof j?.detail === "string" && j.detail) return j.detail.charAt(0).toUpperCase() + j.detail.slice(1);
  if (status === 404) return "That item no longer exists. Reload the page.";
  return "Something went wrong. Try again.";
}

export async function api<T = Record<string, unknown>>(url: string, method: "GET" | "POST" | "PATCH" | "DELETE" = "GET", body?: unknown): Promise<ApiResult<T>> {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      cache: "no-store",
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    return { ok: false, status: 0, message: describe(0, null), data: null };
  }
  const j = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok) return { ok: false, status: res.status, message: describe(res.status, j), data: j };
  return { ok: true, status: res.status, data: (j ?? {}) as T };
}
