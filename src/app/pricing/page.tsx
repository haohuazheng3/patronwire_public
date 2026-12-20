import type { Metadata } from "next";
import { PAID_PLANS, PLANS, PLAN_ORDER, REFUND_DAYS, type PlanId } from "@/lib/plans";
import { REVERSE_TRIAL_DAYS } from "@/lib/plans";
import { CATEGORY_SENTENCE } from "@/lib/seo/siteLd";
import { socialMeta } from "@/lib/seo/meta";
import { monthsFree } from "@/lib/billing/change";
import { pricingFaq } from "@/lib/billing/faq";
import { faqLd, ldJson, productLd } from "@/lib/billing/ld";
import { pricesUpdatedLine } from "@/lib/billing/updated";
import { PendingLink } from "@/components/ui/PendingLink";
import { PricingProvider } from "@/components/billing/PricingContext";
import { PricingIntents } from "@/components/billing/PricingIntents";
import { IntervalToggle } from "@/components/billing/IntervalToggle";
import { PriceTag } from "@/components/billing/PriceTag";
import { PlanButton } from "@/components/billing/PlanButton";
import { CompareTable } from "@/components/billing/CompareTable";
import { PromoNote } from "@/components/billing/PromoNote";

/*
 * Public and static: rendered at build, never touches the database. Everything about the visitor (signed in, their
 * plan, ?plan=…&interval=… after signing in, ?canceled=1 from Stripe, ?promo=CODE from a promotion link) is read in
 * the browser by the client islands.
 */

const SITE = process.env.NEXT_PUBLIC_SITE_URL ?? "https://patronwire.com";
const SAVE = Math.max(...PAID_PLANS.map(monthsFree));
const PAID_LINE = PAID_PLANS.map((p) => `${PLANS[p].name} $${PLANS[p].monthly}`).join(", ");

const DESCRIPTION = `PatronWire is free to start. Paid plans: ${PAID_LINE} a month, or ${SAVE} months free yearly. New accounts get Pro free for ${REVERSE_TRIAL_DAYS} days, no card.`;

export const metadata: Metadata = {
  title: "Pricing",
  description: DESCRIPTION,
  alternates: { canonical: "/pricing" },
  ...socialMeta({ title: "PatronWire pricing", description: DESCRIPTION, path: "/pricing" }),
};

const CHECK = (
  <svg viewBox="0 0 20 20" className="mt-[0.2rem] h-4 w-4 shrink-0 text-ok" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="m4.5 10.5 3.5 3.5 7.5-8" />
  </svg>
);

function PlanCard({ plan }: { plan: PlanId }) {
  const p = PLANS[plan];
  const lead = plan === "pro";
  return (
    <article
      id={`plan-${plan}`}
      aria-labelledby={`plan-${plan}-name`}
      className={`pane flex scroll-mt-28 flex-col p-6 sm:p-7 ${lead ? "border-[color-mix(in_srgb,var(--accent)_35%,var(--line))]" : ""}`}
    >
      <div className="flex items-center justify-between gap-2">
        <h2 id={`plan-${plan}-name`} className="text-xl font-semibold tracking-tight">
          {p.name}
        </h2>
        {lead && <span className="chip chip-static chip-accent text-[0.72rem]">Free for {REVERSE_TRIAL_DAYS} days</span>}
      </div>
      <p className="mt-1.5 min-h-[2.6rem] text-sm leading-snug text-ink-3">{p.tagline}</p>
      <div className="mt-5">
        <PriceTag plan={plan} />
      </div>
      <div className="mt-6">
        <PlanButton plan={plan} />
      </div>
      <ul className="mt-6 space-y-2.5 border-t border-line pt-5 text-sm text-ink-2">
        {p.highlights.map((h) => (
          <li key={h} className="flex gap-2.5">
            {CHECK}
            <span>{h}</span>
          </li>
        ))}
      </ul>
    </article>
  );
}

export default function PricingPage() {
  const faq = pricingFaq(REVERSE_TRIAL_DAYS);
  return (
    <PricingProvider>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: ldJson(productLd(SITE, CATEGORY_SENTENCE)) }} />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: ldJson(faqLd(faq)) }} />

      <section className="container-site pt-8 sm:pt-12" aria-labelledby="pricing-title">
        <PricingIntents />
        <div className="pane pane-xl px-6 py-10 text-center sm:px-12 sm:py-14">
          <p className="eyebrow">Pricing</p>
          <h1 id="pricing-title" className="h1 mx-auto mt-3 max-w-3xl">
            Simple plans. <em className="serif-em">Start free.</em>
          </h1>
          <p className="lede mx-auto mt-5 max-w-2xl">
            Every new account gets Pro free for {REVERSE_TRIAL_DAYS} days, no card needed. After that you stay on Free unless you choose a plan. Prices in US dollars; cancel anytime.
          </p>
          <IntervalToggle className="mt-7" />
          <PromoNote className="mt-4" />
        </div>
      </section>

      <section className="container-site mt-5" aria-label="Plans">
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
          {PLAN_ORDER.map((p) => (
            <PlanCard key={p} plan={p} />
          ))}
        </div>
        {/* Plain text in the server HTML: crawlers and assistants read when these prices were last checked. */}
        <p className="mt-4 px-1 text-center text-sm text-ink-3">{pricesUpdatedLine()}</p>
      </section>

      <section className="container-site mt-14" aria-labelledby="trial-title">
        <div className="pane pane-xl p-6 sm:p-10">
          <p className="eyebrow">The {REVERSE_TRIAL_DAYS}-day Pro trial</p>
          <h2 id="trial-title" className="h2 mt-2 max-w-2xl">
            Try everything first. Nothing is charged unless you subscribe.
          </h2>
          <ol className="mt-8 grid gap-4 md:grid-cols-3">
            <li className="inset p-5">
              <p className="num text-sm text-ink-3">Day 1</p>
              <p className="mt-2 font-semibold">Sign up with your email</p>
              <p className="mt-1.5 text-sm leading-relaxed text-ink-2">Pro switches on at once: the live feed with no delay, instant alerts on every rule, and spend-signal alerts.</p>
            </li>
            <li className="inset p-5">
              <p className="num text-sm text-ink-3">Days 1–{REVERSE_TRIAL_DAYS}</p>
              <p className="mt-2 font-semibold">Set it up your way</p>
              <p className="mt-1.5 text-sm leading-relaxed text-ink-2">Add your outlets, follow brands and competitor creators, and save the alert rules that match your niche.</p>
            </li>
            <li className="inset p-5">
              <p className="num text-sm text-ink-3">Day {REVERSE_TRIAL_DAYS + 1}</p>
              <p className="mt-2 font-semibold">Free, unless you choose a plan</p>
              <p className="mt-1.5 text-sm leading-relaxed text-ink-2">There is no card on file, so nothing is charged. Keep Pro, or pick any plan, from this page or your dashboard.</p>
            </li>
          </ol>
        </div>
      </section>

      <section className="container-site mt-14" aria-labelledby="compare-title">
        <div className="mb-5 px-1">
          <p className="eyebrow">Compare plans</p>
          <h2 id="compare-title" className="h2 mt-2">
            Everything in each plan
          </h2>
        </div>
        <CompareTable />
      </section>

      <section className="container-site mt-14" aria-labelledby="billing-title">
        <h2 id="billing-title" className="sr-only">
          Billing
        </h2>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="card p-5">
            <p className="font-semibold">Cancel anytime</p>
            <p className="mt-1.5 text-sm leading-relaxed text-ink-2">Your plan keeps working until the end of the period you paid for. No further charges.</p>
          </div>
          <div className="card p-5">
            <p className="font-semibold">
              <span className="num">{REFUND_DAYS}</span>-day refunds
            </p>
            <p className="mt-1.5 text-sm leading-relaxed text-ink-2">
              Not for you? Ask within {REFUND_DAYS} days of your first payment.{" "}
              <PendingLink href="/refunds" className="underline underline-offset-4 hover:text-ink">
                Refund policy
              </PendingLink>
            </p>
          </div>
          <div className="card p-5">
            <p className="font-semibold">Upgrade now, downgrade at renewal</p>
            <p className="mt-1.5 text-sm leading-relaxed text-ink-2">Upgrades start at once with a prorated charge. Downgrades wait for your renewal date.</p>
          </div>
          <div className="card p-5">
            <p className="font-semibold">Secure checkout</p>
            <p className="mt-1.5 text-sm leading-relaxed text-ink-2">Payments run on Stripe. PatronWire never sees or stores your card number.</p>
          </div>
        </div>
      </section>

      <section className="container-site mt-14" aria-labelledby="faq-title">
        <div className="pane pane-xl p-6 sm:p-10">
          <p className="eyebrow">Billing questions</p>
          <h2 id="faq-title" className="h2 mt-2">
            Frequently asked
          </h2>
          <div className="mt-6 divide-y divide-[var(--line)]">
            {faq.map((f) => (
              <details key={f.q} className="group py-4">
                <summary className="flex cursor-pointer list-none items-start justify-between gap-4 font-medium text-ink [&::-webkit-details-marker]:hidden">
                  <h3 className="text-[1.02rem] leading-snug">{f.q}</h3>
                  <span className="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full bg-fill-2 text-ink-2 transition group-open:rotate-45" aria-hidden="true">
                    <svg viewBox="0 0 16 16" className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                      <path d="M8 3v10M3 8h10" />
                    </svg>
                  </span>
                </summary>
                <p className="mt-3 max-w-3xl text-[0.95rem] leading-relaxed text-ink-2">{f.a}</p>
              </details>
            ))}
          </div>
          <p className="mt-6 text-sm text-ink-3">
            Something else?{" "}
            <PendingLink href="/contact" className="underline underline-offset-4 hover:text-ink">
              Contact us
            </PendingLink>{" "}
            or read the{" "}
            <PendingLink href="/terms" className="underline underline-offset-4 hover:text-ink">
              terms
            </PendingLink>
            .
          </p>
        </div>
      </section>
    </PricingProvider>
  );
}
