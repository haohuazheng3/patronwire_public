import { ensureUser, unauthorized } from "@/lib/auth";
import { BillingPermissionError, liveSubscription, setCancelAtPeriodEnd } from "@/lib/billing";
import { stripeConfigured } from "@/lib/stripe";
import { PLANS, isPaidPlan } from "@/lib/plans";
import { shortDate } from "@/lib/billing/change";
import { sendEmail } from "@/lib/mail/send";
import { env } from "@/lib/env";
import { rateLimit } from "@/lib/rate-limit";
import { logOps } from "@/lib/ops";
import { recordError, errorMessage } from "@/lib/errors";
import { badRequest, forbidden, json, readJson, sameOrigin } from "@/lib/billing/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST { action: "cancel" | "resume" } → { ok: true, cancelAtPeriodEnd, endsAt }.
 * Cancelling ends the plan at the close of the paid period: everything keeps working until then and nothing more
 * is charged. Resume takes that back. Idempotent: asking for the state it is already in changes nothing.
 * A cancellation is confirmed by email (people want it in writing); a failed email never undoes it.
 */
export async function POST(req: Request) {
  if (!sameOrigin(req)) return forbidden();
  let userId: string | null = null;
  let action: "cancel" | "resume" | null = null;
  try {
    const u = await ensureUser();
    if (!u) return unauthorized();
    userId = u.id;
    const body = (await readJson(req)) as { action?: unknown } | null;
    if (body?.action !== "cancel" && body?.action !== "resume") return badRequest("action must be cancel|resume");
    action = body.action;
    const cancel = action === "cancel";
    const live = await liveSubscription(u.id);
    if (!live || !isPaidPlan(live.plan)) return badRequest("no_subscription", "There's no paid plan to change.");
    if (live.cancelAtPeriodEnd === cancel) {
      return json({ ok: true, cancelAtPeriodEnd: cancel, endsAt: live.currentPeriodEnd?.toISOString() ?? null });
    }
    if (!stripeConfigured()) return json({ error: "billing_unavailable", message: "Billing is offline for a moment. Try again shortly." }, 503);
    if (!(await rateLimit(`billing:cancel:${u.id}`, 10, 10 * 60_000))) {
      return json({ error: "rate_limited", message: "Too many tries. Wait a few minutes, then try again." }, 429);
    }
    const r = await setCancelAtPeriodEnd(live.id, cancel);
    await logOps("billing", "info", cancel ? `subscription set to cancel (${live.plan})` : `subscription resumed (${live.plan})`, { userId: u.id, endsAt: r.endsAt });
    if (cancel && u.email) await confirmByEmail(u.email, PLANS[live.plan].name, r.endsAt, u.id);
    return json({ ok: true, cancelAtPeriodEnd: r.cancelAtPeriodEnd, endsAt: r.endsAt });
  } catch (e) {
    await recordError("server", `subscription ${action ?? "change"} failed: ${errorMessage(e)}`, { userId }, { route: "/api/billing/cancel" });
    if (e instanceof BillingPermissionError) return json({ error: "billing_unavailable", message: "Subscription changes are offline for a moment. Try again shortly, or use Manage billing." }, 503);
    return json({ error: "cancel_failed", message: "Nothing changed. Try again in a minute." }, 502);
  }
}

async function confirmByEmail(to: string, planName: string, endsAt: string | null, userId: string): Promise<void> {
  const until = shortDate(endsAt);
  const site = env.siteUrl();
  try {
    await sendEmail({
      to,
      kind: "billing",
      subject: `Your PatronWire ${planName} plan is cancelled`,
      text: [
        `Your ${planName} plan is cancelled and will not renew.`,
        until ? `Everything keeps working until ${until}. After that your account moves to the Free plan; nothing more is charged.` : "Nothing more is charged. Your account moves to the Free plan at the end of the period you paid for.",
        "",
        `Changed your mind? Resume the plan any time before then: ${site}/dashboard?tab=plan`,
        "",
        "— PatronWire",
      ].join("\n"),
    });
  } catch (e) {
    await recordError("server", `cancellation email failed: ${errorMessage(e)}`, { userId }, { route: "/api/billing/cancel", severity: "warn" });
  }
}
