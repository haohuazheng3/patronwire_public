import type { Metadata } from "next";
import { ensureUser } from "@/lib/auth";
import { syncCheckoutSession, type CheckoutOutcome } from "@/lib/billing";
import { stripeConfigured } from "@/lib/stripe";
import { PLANS } from "@/lib/plans";
import { intervalWord, pickLabel, shortDate } from "@/lib/billing/change";
import { recordError, errorMessage } from "@/lib/errors";
import { env } from "@/lib/env";
import { PendingLink } from "@/components/ui/PendingLink";
import { CheckoutRetry } from "@/components/billing/CheckoutRetry";
import { PurchaseTracked } from "@/components/billing/PurchaseTracked";
import { signInHref } from "@/components/auth/signInState";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Your plan",
  robots: { index: false, follow: false },
};

type View = CheckoutOutcome | { state: "error" } | { state: "none" };

/**
 * Stripe's success_url (members only: the proxy sends visitors to sign in first). Verifies the Checkout Session
 * itself — this person's, complete, and paid according to Stripe (lib/billing.ts syncCheckoutSession) — and only
 * then mirrors the subscription, so the plan is unlocked before the webhook lands. A paid session whose
 * subscription is not live in our records yet shows a pending state that re-checks by itself. A session without a
 * confirmed payment says so and points back to the plans; nothing is unlocked on the strength of the link alone.
 * An old link (the session lapsed unpaid, or the subscription has ended since) says so plainly, without re-checking.
 */
export default async function CheckoutSuccessPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const sessionId = typeof sp.session_id === "string" ? sp.session_id : null;
  const user = await ensureUser().catch(() => null);

  if (!user) {
    const back = sessionId ? `/checkout/success?session_id=${encodeURIComponent(sessionId)}` : "/checkout/success";
    return (
      <Shell>
        <div className="pane pane-xl p-7 sm:p-10">
          <p className="eyebrow">Almost there</p>
          <h1 className="h2 mt-3">Sign in to see your plan.</h1>
          <p className="mt-3 text-ink-2">Use the email address you checked out with.</p>
          <a href={signInHref(back)} className="btn btn-primary mt-6">
            Sign in
          </a>
        </div>
      </Shell>
    );
  }

  let view: View = { state: "none" };
  if (sessionId) {
    if (!stripeConfigured()) view = { state: "error" };
    else {
      try {
        view = await syncCheckoutSession(sessionId, user.id);
      } catch (e) {
        await recordError("server", `checkout success sync failed: ${errorMessage(e)}`, { userId: user.id }, { route: "/checkout/success" });
        view = { state: "error" };
      }
    }
  }

  if (view.state === "active") {
    const plan = PLANS[view.plan];
    const date = shortDate(view.currentPeriodEnd);
    return (
      <Shell>
        {sessionId && <PurchaseTracked sessionId={sessionId} purchase={view.purchase} />}
        <div className="pane pane-xl p-7 sm:p-10">
          <p className="eyebrow flex items-center gap-2">
            <span className="dot dot-ok" aria-hidden="true" /> Payment confirmed
          </p>
          <h1 className="h1 mt-3">
            You&rsquo;re on <em className="serif-em">{plan.name}</em>.
          </h1>
          <p className="lede mt-4">
            {intervalWord(view.interval).replace(/^./, (c) => c.toUpperCase())} plan
            {date ? (
              <>
                {" · "}
                {view.cancelAtPeriodEnd ? "ends on " : "renews on "}
                <span className="num text-ink">{date}</span>
              </>
            ) : null}
            {view.status === "past_due" ? " · Stripe is retrying your payment" : ""}
          </p>
          <ul className="mt-6 grid gap-2.5 text-sm text-ink-2 sm:grid-cols-2">
            {plan.highlights.map((h) => (
              <li key={h} className="flex gap-2.5">
                <svg viewBox="0 0 20 20" className="mt-[0.2rem] h-4 w-4 shrink-0 text-ok" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="m4.5 10.5 3.5 3.5 7.5-8" />
                </svg>
                <span>{h}</span>
              </li>
            ))}
          </ul>
        </div>

        <h2 className="eyebrow mt-10 px-1">Next steps</h2>
        <div className="mt-3 grid gap-4 sm:grid-cols-2">
          <div className="pane flex flex-col p-6">
            <p className="h3">Set up your alerts</p>
            <p className="mt-2 flex-1 text-sm leading-relaxed text-ink-2">Add your outlet and niche, follow the brands you want to pitch, and choose how fast each alert reaches you.</p>
            <PendingLink href="/dashboard?setup=1" className="btn btn-primary mt-5 self-start">
              Set up alerts
            </PendingLink>
          </div>
          <div className="pane flex flex-col p-6">
            <p className="h3">Install the app</p>
            <p className="mt-2 flex-1 text-sm leading-relaxed text-ink-2">Get instant alerts as notifications on your phone or desktop, with email as the backup.</p>
            <PendingLink href="/install" className="btn btn-ghost mt-5 self-start">
              Install the app
            </PendingLink>
          </div>
        </div>
        <p className="mt-6 px-1 text-sm text-ink-3">
          Change plans, update your card or cancel any time from{" "}
          <PendingLink href="/dashboard?tab=plan" className="underline underline-offset-4 hover:text-ink">
            your dashboard
          </PendingLink>
          .
        </p>
      </Shell>
    );
  }

  if (view.state === "ended") {
    const picked = view.plan && view.interval ? pickLabel({ plan: view.plan, interval: view.interval }) : null;
    return (
      <Shell>
        <div className="pane pane-xl p-7 sm:p-10">
          <p className="eyebrow">Checkout</p>
          <h1 className="h2 mt-3">{view.reason === "expired" ? "This checkout expired before it was paid." : "This subscription has ended."}</h1>
          <p className="mt-3 max-w-xl text-ink-2">
            {view.reason === "expired"
              ? `Nothing was charged${picked ? ` for ${picked}` : ""}. Pick a plan again whenever you're ready.`
              : `${picked ? `The ${picked} plan from this checkout` : "The plan from this checkout"} is no longer active, so nothing more is charged for it. Your current plan is on your dashboard.`}
          </p>
          <div className="mt-6 flex flex-wrap gap-3">
            <PendingLink href="/pricing" className="btn btn-primary">
              See plans
            </PendingLink>
            <PendingLink href="/dashboard?tab=plan" className="btn btn-ghost">
              Open dashboard
            </PendingLink>
          </div>
        </div>
      </Shell>
    );
  }

  if (view.state === "unpaid") {
    const picked = view.plan && view.interval ? pickLabel({ plan: view.plan, interval: view.interval }) : null;
    const unfinished = view.reason === "open";
    return (
      <Shell>
        <div className="pane pane-xl p-7 sm:p-10">
          <p className="eyebrow flex items-center gap-2">
            <span className="dot dot-warn" aria-hidden="true" /> Checkout
          </p>
          <h1 className="h2 mt-3">Payment not completed.</h1>
          <p className="mt-3 max-w-xl text-ink-2">
            {unfinished
              ? `This checkout${picked ? ` for ${picked}` : ""} was never finished, so nothing was charged. Pick a plan again whenever you're ready.`
              : `Stripe has not confirmed a payment for this checkout${picked ? ` (${picked})` : ""}, so it has not unlocked anything yet. If you paid by bank debit or another method that takes time to clear, your plan switches on by itself once the payment goes through. If the payment failed, nothing was charged.`}
          </p>
          <div className="mt-6 flex flex-wrap gap-3">
            <PendingLink href="/pricing" className="btn btn-primary">
              Back to pricing
            </PendingLink>
            <PendingLink href="/dashboard?tab=plan" className="btn btn-ghost">
              Open dashboard
            </PendingLink>
          </div>
        </div>
        <p className="mt-6 px-1 text-sm text-ink-3">
          Charged, and still seeing this? Email{" "}
          <a className="underline underline-offset-4 hover:text-ink" href={`mailto:${env.contactEmail()}`}>
            {env.contactEmail()}
          </a>{" "}
          and we&rsquo;ll sort it out.
        </p>
      </Shell>
    );
  }

  if (view.state === "pending" || view.state === "error") {
    const picked = view.state === "pending" && view.plan && view.interval ? pickLabel({ plan: view.plan, interval: view.interval }) : null;
    return (
      <Shell>
        <div className="pane pane-xl p-7 sm:p-10">
          <p className="eyebrow flex items-center gap-2">
            <span className={`dot ${view.state === "error" ? "dot-warn" : "dot-live"}`} aria-hidden="true" /> {view.state === "error" ? "Can't reach Stripe" : "Confirming"}
          </p>
          <h1 className="h2 mt-3">{view.state === "error" ? "We couldn't check your payment just now." : "Finishing up with Stripe."}</h1>
          <p className="mt-3 max-w-xl text-ink-2">
            {view.state === "error"
              ? "Your payment is handled by Stripe either way. Check again in a moment; your plan also unlocks by itself as soon as Stripe tells us."
              : `This usually takes a few seconds. ${picked ? `${picked} unlocks` : "Your plan unlocks"} as soon as Stripe confirms the payment.`}
          </p>
          {/* The shape of what is coming: plan name and renewal line. */}
          <div className="mt-7 space-y-3" aria-hidden="true">
            <div className="skeleton h-9 w-56" />
            <div className="skeleton h-4 w-72 max-w-full" />
          </div>
          <div className="mt-8">
            <CheckoutRetry />
          </div>
        </div>
        <p className="mt-6 px-1 text-sm text-ink-3">
          Paid, and still nothing after a few minutes? Email{" "}
          <a className="underline underline-offset-4 hover:text-ink" href={`mailto:${env.contactEmail()}`}>
            {env.contactEmail()}
          </a>{" "}
          and we&rsquo;ll sort it out.
        </p>
      </Shell>
    );
  }

  // No session in the link, or one that isn't this account's.
  return (
    <Shell>
      <div className="pane pane-xl p-7 sm:p-10">
        <p className="eyebrow">Checkout</p>
        <h1 className="h2 mt-3">{view.state === "invalid" ? "We couldn't match this checkout to your account." : "Nothing to confirm here."}</h1>
        <p className="mt-3 max-w-xl text-ink-2">
          {view.state === "invalid"
            ? "If you paid with another account, sign in with that email. Your plan always shows on your dashboard."
            : "Your plan and billing live on your dashboard."}
        </p>
        <div className="mt-6 flex flex-wrap gap-3">
          <PendingLink href="/dashboard?tab=plan" className="btn btn-primary">
            Open dashboard
          </PendingLink>
          <PendingLink href="/pricing" className="btn btn-ghost">
            See plans
          </PendingLink>
        </div>
      </div>
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return <section className="container-narrow pt-8 sm:pt-14">{children}</section>;
}
