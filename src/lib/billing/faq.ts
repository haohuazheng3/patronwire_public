/**
 * Billing questions for /pricing: one list feeds both the visible answers and the FAQPage JSON-LD, so they can
 * never differ. Every number comes from lib/plans.ts (or the trial length passed in); nothing is claimed that the
 * billing code does not do.
 */
import { PAID_PLANS, PLANS, REFUND_DAYS } from "../plans";
import { env } from "../env";
import { monthsFree } from "./change";

export interface Faq {
  q: string;
  a: string;
}

export function pricingFaq(trialDays: number): Faq[] {
  const free = Math.max(...PAID_PLANS.map(monthsFree));
  const paid = PAID_PLANS.map((p) => `${PLANS[p].name} $${PLANS[p].monthly}`).join(", ");
  return [
    {
      q: "Do I need a credit card to start?",
      a: `No. You sign up with just your email address. The Free plan stays free, and every new account gets Pro free for its first ${trialDays} days without a card.`,
    },
    {
      q: `What happens when the ${trialDays}-day Pro trial ends?`,
      a: "Your account moves to the Free plan by itself. Nothing is charged, because there is no card on file. Subscribe whenever you want the paid features back.",
    },
    {
      q: "How much do the paid plans cost?",
      a: `${paid} a month, billed in US dollars. Paying yearly costs the same as ${12 - free} months of monthly billing, so ${free} months are free.`,
    },
    {
      q: "Can I cancel anytime?",
      a: "Yes, from your dashboard or Stripe's billing page. Your plan keeps working until the end of the period you paid for; after that nothing more is charged and your account moves to Free.",
    },
    {
      q: "What happens if I upgrade or downgrade?",
      a: "An upgrade starts right away and Stripe charges the prorated difference for the rest of your billing period. A downgrade starts at your next renewal: you keep your current plan until then, and nothing is refunded for the time already paid.",
    },
    {
      q: "Can I switch between monthly and yearly?",
      a: "Monthly to yearly works at any time: the yearly plan starts at once and the unused part of your month is credited. A yearly plan moves to monthly at renewal: turn off auto-renew, then choose a monthly plan when the year ends.",
    },
    {
      q: "Do you offer refunds?",
      a: `Yes, within ${REFUND_DAYS} days of your first payment for a plan. Email ${env.contactEmail()} from the address on your account. The refund policy page has the details.`,
    },
    {
      q: "How is payment handled?",
      a: "Checkout runs on Stripe, which shows the payment methods available where you are. PatronWire never sees or stores your card number. If you have a promotion code, enter it on Stripe's checkout page.",
    },
  ];
}
