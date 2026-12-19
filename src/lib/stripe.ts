import Stripe from "stripe";
import { env } from "./env";

let _stripe: Stripe | null = null;

/** Whether the Stripe key is present (billing routes answer 503 without it instead of throwing). */
export function stripeConfigured(): boolean {
  return Boolean(env.stripeKey());
}

/**
 * Stripe through the owner's organisation key, scoped to the shared account with the Stripe-Context header
 * (STRIPE_CONTEXT = acct_…). The account is shared with sibling products, so everything we create is tagged
 * metadata.app = "patronwire" and the webhook ignores anything else.
 *
 * The organisation key lacks "Invoices Read" and "Payment Method Configurations": nothing here may depend on those
 * endpoints (no invoice previews, no payment_method_configuration on Checkout — Stripe uses the account default).
 */
export function stripe(): Stripe {
  if (_stripe) return _stripe;
  const key = env.stripeKey();
  if (!key) throw new Error("STRIPE_SECRET_KEY is not set");
  _stripe = new Stripe(key, {
    // The account is pinned to this version (env); the library's types follow its own latest version.
    apiVersion: env.stripeApiVersion() as Stripe.LatestApiVersion,
    stripeContext: env.stripeContext() || undefined,
    appInfo: { name: "PatronWire", url: "https://patronwire.com" },
    maxNetworkRetries: 2,
    timeout: 20_000,
  });
  return _stripe;
}
