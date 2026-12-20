/**
 * The promotion code a pricing link carries (/pricing?promo=CODE). Client-safe and pure.
 *
 * The browser only passes the code along: into the checkout request, and into the address the sign-in sheet comes
 * back to. Whether it is a code this site accepts is decided on the server (STRIPE_PROMO_CODES); one that is not is
 * dropped there without an error. The shape check here is not that decision — it only keeps a link from putting
 * arbitrary text into the page's "will be applied" line.
 */
import type { PlanPick } from "@/lib/billing/change";

export const PROMO_PARAM = "promo";

/** Letters, digits, "-" and "_", at most 64: the shape of a promotion code. Anything else is no code. */
export function promoFromSearch(search: string | URLSearchParams): string | null {
  let raw: string | null;
  try {
    raw = (typeof search === "string" ? new URLSearchParams(search) : search).get(PROMO_PARAM);
  } catch {
    return null;
  }
  const code = raw?.trim() ?? "";
  return /^[A-Za-z0-9_-]{1,64}$/.test(code) ? code : null;
}

/**
 * Where the sign-in sheet sends someone who picked a plan while signed out: back to the pricing page, where
 * checkout continues by itself. A promotion code in the address comes along, or it would be gone by the time
 * checkout opens.
 */
export function pricingNext(pick: PlanPick, promo?: string | null): string {
  return `/pricing?plan=${pick.plan}&interval=${pick.interval}${promo ? `&${PROMO_PARAM}=${encodeURIComponent(promo)}` : ""}`;
}
