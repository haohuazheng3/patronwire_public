import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { env } from "@/lib/env";
import { allowedPromo } from "@/lib/billing/checkout";
import { stripeConfigured } from "@/lib/stripe";

const NAMES = ["STRIPE_ORG_API", "STRIPE_SECRET_KEY", "STRIPE_PROMO_CODES"] as const;

describe("Stripe environment", () => {
  const before: Record<string, string | undefined> = {};
  beforeEach(() => {
    for (const n of NAMES) {
      before[n] = process.env[n];
      delete process.env[n];
    }
  });
  afterEach(() => {
    for (const n of NAMES) {
      if (before[n] === undefined) delete process.env[n];
      else process.env[n] = before[n];
    }
  });

  it("reads the key from STRIPE_ORG_API", () => {
    process.env.STRIPE_ORG_API = "org-key";
    expect(env.stripeKey()).toBe("org-key");
    expect(stripeConfigured()).toBe(true);
  });

  it("prefers STRIPE_ORG_API over the earlier name when both are set", () => {
    process.env.STRIPE_ORG_API = "org-key";
    process.env.STRIPE_SECRET_KEY = "old-key";
    expect(env.stripeKey()).toBe("org-key");
  });

  it("still reads STRIPE_SECRET_KEY while a deployment's variables are being renamed", () => {
    process.env.STRIPE_SECRET_KEY = "old-key";
    expect(env.stripeKey()).toBe("old-key");
    // An empty new name does not shadow the old one.
    process.env.STRIPE_ORG_API = "";
    expect(env.stripeKey()).toBe("old-key");
  });

  it("does not take a pulled placeholder for a key", () => {
    process.env.STRIPE_ORG_API = "[SENSITIVE]";
    expect(env.stripeKey()).toBe("");
    expect(stripeConfigured()).toBe(false);
    process.env.STRIPE_SECRET_KEY = "old-key";
    expect(env.stripeKey()).toBe("old-key");
  });

  it("is not configured with neither", () => {
    expect(env.stripeKey()).toBe("");
    expect(stripeConfigured()).toBe(false);
  });

  it("accepts no promotion code by default", () => {
    expect(env.stripePromoCodes()).toEqual([]);
    expect(allowedPromo("ANYTHING", env.stripePromoCodes())).toBeNull();
    process.env.STRIPE_PROMO_CODES = " , ,";
    expect(env.stripePromoCodes()).toEqual([]);
  });

  it("reads STRIPE_PROMO_CODES as a comma-separated list", () => {
    process.env.STRIPE_PROMO_CODES = "LAUNCH20, Creator50 ,,FRIENDS";
    expect(env.stripePromoCodes()).toEqual(["LAUNCH20", "Creator50", "FRIENDS"]);
    expect(allowedPromo("friends", env.stripePromoCodes())).toBe("FRIENDS");
    expect(allowedPromo("INTERNALTEST100", env.stripePromoCodes())).toBeNull();
  });
});
