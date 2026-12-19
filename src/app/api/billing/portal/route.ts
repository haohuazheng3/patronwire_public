import { ensureUser, unauthorized } from "@/lib/auth";
import { billingCustomerId, isPermissionError, portalUrl } from "@/lib/billing";
import { stripeConfigured } from "@/lib/stripe";
import { rateLimit } from "@/lib/rate-limit";
import { recordError, errorMessage } from "@/lib/errors";
import { forbidden, json, readJson, safePath, sameOrigin } from "@/lib/billing/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST (optional { returnTo: "/dashboard?tab=plan" }) → { url } of a Stripe customer-portal session. */
export async function POST(req: Request) {
  if (!sameOrigin(req)) return forbidden();
  let userId: string | null = null;
  try {
    const u = await ensureUser();
    if (!u) return unauthorized();
    userId = u.id;
    const body = (await readJson(req)) as { returnTo?: unknown } | null;
    const returnTo = safePath(body?.returnTo) ?? "/dashboard?tab=plan";
    if (!stripeConfigured()) return json({ error: "billing_unavailable", message: "Billing is offline for a moment. Your plan keeps working." }, 503);
    const customerId = await billingCustomerId(u.id);
    if (!customerId) return json({ error: "no_customer", message: "There's no billing account yet. Choose a plan first.", url: "/pricing" }, 404);
    if (!(await rateLimit(`billing:portal:${u.id}`, 20, 10 * 60_000))) {
      return json({ error: "rate_limited", message: "Too many tries. Wait a few minutes, then try again." }, 429);
    }
    return json({ url: await portalUrl(customerId, returnTo) });
  } catch (e) {
    await recordError("server", `billing portal failed: ${errorMessage(e)}`, { userId }, { route: "/api/billing/portal" });
    if (isPermissionError(e)) return json({ error: "billing_unavailable", message: "Billing is offline for a moment. Your plan keeps working." }, 503);
    return json({ error: "portal_failed", message: "Billing didn't open. Try again in a minute." }, 502);
  }
}
