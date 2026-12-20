import { ensureUser, unauthorized } from "@/lib/auth";
import { createCheckout, isPermissionError, liveSubscription } from "@/lib/billing";
import { stripeConfigured } from "@/lib/stripe";
import { isPaidPlan } from "@/lib/plans";
import { rateLimit } from "@/lib/rate-limit";
import { recordError, errorMessage } from "@/lib/errors";
import { badRequest, forbidden, json, parsePlanPick, readJson, sameOrigin } from "@/lib/billing/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST { plan, interval, promo? } → { url } (Stripe Checkout). Signed in only. Someone who already has a live paid
 * plan gets { url: null, redirect: "/dashboard?tab=plan" }: switching plans goes through /api/billing/change
 * instead, so nobody ends up with two subscriptions. Someone who paid a moment ago, before our mirror caught up,
 * gets { url: null, redirect: "/checkout/success?session_id=…" } (lib/billing.ts createCheckout).
 *
 * `promo` is a promotion code the pricing URL carried. It is applied only if STRIPE_PROMO_CODES lists it; anything
 * else is dropped without an error, so the answer never reveals which codes exist.
 */
export async function POST(req: Request) {
  if (!sameOrigin(req)) return forbidden();
  let userId: string | null = null;
  try {
    const u = await ensureUser();
    if (!u) return unauthorized();
    userId = u.id;
    const body = await readJson(req);
    const pick = parsePlanPick(body);
    if (!pick) return badRequest("plan must be scout|pro|studio and interval month|year");
    const promo = (body as { promo?: unknown } | null)?.promo;
    if (!stripeConfigured()) return json({ error: "billing_unavailable", message: "Checkout is offline for a moment. Try again shortly." }, 503);
    if (!(await rateLimit(`billing:checkout:${u.id}`, 12, 10 * 60_000))) {
      return json({ error: "rate_limited", message: "Too many checkout attempts. Wait a few minutes, then try again." }, 429);
    }
    const live = await liveSubscription(u.id);
    if (live && isPaidPlan(live.plan)) return json({ url: null, redirect: "/dashboard?tab=plan" });
    return json(await createCheckout(u, pick, { promo }));
  } catch (e) {
    await recordError("server", `checkout failed: ${errorMessage(e)}`, { userId }, { route: "/api/billing/checkout" });
    if (isPermissionError(e)) return json({ error: "billing_unavailable", message: "Checkout is offline for a moment. Try again shortly." }, 503);
    return json({ error: "checkout_failed", message: "Checkout didn't open. Try again in a minute." }, 502);
  }
}
