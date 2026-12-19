import { ensureUser, unauthorized } from "@/lib/auth";
import { BillingPermissionError, ChangeRefused, billingCustomerId, changePlan, portalUrl } from "@/lib/billing";
import { stripeConfigured } from "@/lib/stripe";
import { REFUSAL_COPY } from "@/lib/billing/change";
import { rateLimit } from "@/lib/rate-limit";
import { logOps } from "@/lib/ops";
import { recordError, errorMessage } from "@/lib/errors";
import { badRequest, forbidden, json, parsePlanPick, readJson, sameOrigin } from "@/lib/billing/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST { plan, interval } → { ok: true, effective: "now" | "period_end", startsAt? }.
 * Upgrades (and monthly → yearly) take effect now with proration; downgrades at the end of the paid period
 * (lib/billing.ts changePlan, rules in lib/billing/change.ts). Yearly → monthly is refused with a 400 explaining
 * the way (turn off renewal, pick monthly at the end). An upgrade whose payment the bank must confirm (or that has
 * no card to charge) answers 409 { error: "payment_pending", url } with the billing portal, where it can be finished.
 */
export async function POST(req: Request) {
  if (!sameOrigin(req)) return forbidden();
  let userId: string | null = null;
  try {
    const u = await ensureUser();
    if (!u) return unauthorized();
    userId = u.id;
    const pick = parsePlanPick(await readJson(req));
    if (!pick) return badRequest("plan must be scout|pro|studio and interval month|year");
    if (!stripeConfigured()) return json({ error: "billing_unavailable", message: "Plan changes are offline for a moment. Your current plan keeps working." }, 503);
    if (!(await rateLimit(`billing:change:${u.id}`, 10, 10 * 60_000))) {
      return json({ error: "rate_limited", message: "Too many plan changes in a row. Wait a few minutes, then try again." }, 429);
    }
    const r = await changePlan(u.id, pick);
    if (r.pending) {
      const customerId = await billingCustomerId(u.id);
      const url = customerId ? await portalUrl(customerId).catch(() => null) : null;
      await logOps("billing", "warn", `plan change to ${pick.plan}/${pick.interval} waits for the bank`, { userId: u.id });
      // Nothing about the plan changes until the payment goes through. If it never does, Stripe drops the upgrade
      // within a day and the webhook puts back a waiting downgrade or cancellation (lib/billing.ts upgradeNow).
      return json(
        {
          error: "payment_pending",
          message:
            "The payment needs one more step: your bank wants to confirm it, or there's no card on file yet. Finish it in billing. Until it goes through you keep your current plan, and if it isn't paid within a day the upgrade is dropped.",
          url,
        },
        409,
      );
    }
    await logOps("billing", "info", `plan change to ${pick.plan}/${pick.interval} (${r.effective})`, { userId: u.id, startsAt: r.startsAt ?? null });
    return json({ ok: true, effective: r.effective, startsAt: r.startsAt ?? null });
  } catch (e) {
    if (e instanceof ChangeRefused) {
      if (e.reason === "unknown_price") {
        await recordError("server", "plan change: unknown price on the live subscription", { userId }, { route: "/api/billing/change" });
        return json({ error: "change_failed", detail: e.reason, message: REFUSAL_COPY.unknown_price }, 502);
      }
      return badRequest(e.reason, REFUSAL_COPY[e.reason]);
    }
    await recordError("server", `plan change failed: ${errorMessage(e)}`, { userId }, { route: "/api/billing/change" });
    if (e instanceof BillingPermissionError) return json({ error: "billing_unavailable", message: "Plan changes are offline for a moment. Your current plan keeps working." }, 503);
    return json({ error: "change_failed", message: "The plan didn't change. Try again in a minute." }, 502);
  }
}
