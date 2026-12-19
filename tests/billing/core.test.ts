import { describe, expect, it } from "vitest";
import {
  APP_TAG,
  appTagOf,
  checkoutMetadata,
  customerIdOf,
  endsScheduled,
  isOurs,
  keepGoingParams,
  payeeDisplayName,
  planFromPrice,
  planInForce,
  priceIdFor,
  subscriptionRow,
  type PriceLookup,
  type SubscriptionLike,
} from "@/lib/billing/core";

const IDS: Record<string, string> = {
  "scout/month": "price_scout_m",
  "scout/year": "price_scout_y",
  "pro/month": "price_pro_m",
  "pro/year": "price_pro_y",
  "studio/month": "price_studio_m",
  "studio/year": "price_studio_y",
};
const lookup: PriceLookup = (plan, interval) => IDS[`${plan}/${interval}`] ?? "";
const none: PriceLookup = () => "";

describe("priceIdFor", () => {
  it("returns the configured id for every plan × interval", () => {
    expect(priceIdFor("scout", "month", lookup)).toBe("price_scout_m");
    expect(priceIdFor("studio", "year", lookup)).toBe("price_studio_y");
  });
  it("refuses to open checkout on a missing price", () => {
    expect(() => priceIdFor("pro", "year", none)).toThrow("STRIPE_PRICE_PRO_YEAR is not set");
  });
  it("reads STRIPE_PRICE_{PLAN}_{INTERVAL} from the environment by default", () => {
    process.env.STRIPE_PRICE_PRO_MONTH = "price_env_pro_m";
    try {
      expect(priceIdFor("pro", "month")).toBe("price_env_pro_m");
    } finally {
      delete process.env.STRIPE_PRICE_PRO_MONTH;
    }
  });
});

describe("planFromPrice", () => {
  it("prefers the price's own metadata (plan + interval)", () => {
    expect(planFromPrice({ id: "price_other", metadata: { plan: "studio", interval: "year" } }, lookup)).toEqual({ plan: "studio", interval: "year" });
  });
  it("takes the interval from recurring when metadata names only the plan", () => {
    expect(planFromPrice({ id: "x", metadata: { plan: "scout" }, recurring: { interval: "year" } }, lookup)).toEqual({ plan: "scout", interval: "year" });
  });
  it("maps every configured price id back to its plan and interval", () => {
    for (const [key, id] of Object.entries(IDS)) {
      const [plan, interval] = key.split("/");
      expect(planFromPrice({ id }, lookup)).toEqual({ plan, interval });
    }
  });
  it("falls back to the amount on a monthly / yearly price", () => {
    expect(planFromPrice({ id: "unknown", unit_amount: 2000, recurring: { interval: "month" } }, none)).toEqual({ plan: "pro", interval: "month" });
    expect(planFromPrice({ id: "unknown", unit_amount: 30000, recurring: { interval: "year" } }, none)).toEqual({ plan: "studio", interval: "year" });
  });
  it("uses the subscription's metadata only as a last resort", () => {
    expect(planFromPrice({ id: "unknown", unit_amount: 1234, recurring: { interval: "month" } }, none, { plan: "pro", interval: "year" })).toEqual({ plan: "pro", interval: "month" });
    expect(planFromPrice({ id: "unknown" }, none, { plan: "studio", interval: "year" })).toEqual({ plan: "studio", interval: "year" });
  });
  it("is null for prices that are not PatronWire's", () => {
    expect(planFromPrice({ id: "price_sibling", unit_amount: 500, recurring: { interval: "month" } }, lookup)).toBeNull();
    expect(planFromPrice(null, lookup)).toBeNull();
    expect(planFromPrice({ id: "x", metadata: { plan: "free" } }, lookup)).toBeNull();
  });
});

describe("planInForce (downgrade waits for the period end)", () => {
  const end = 1_800_000_000;
  it("keeps the paid plan until paid_until, with the price's plan next", () => {
    expect(planInForce("scout", { paid_plan: "pro", paid_until: String(end) }, end)).toEqual({ plan: "pro", nextPlan: "scout" });
  });
  it("lets the price's plan take over once the period rolled over", () => {
    expect(planInForce("scout", { paid_plan: "pro", paid_until: String(end) }, end + 2_592_000)).toEqual({ plan: "scout", nextPlan: null });
  });
  it("ignores a paid_plan that is not higher than the price's plan", () => {
    expect(planInForce("studio", { paid_plan: "pro", paid_until: String(end) }, end)).toEqual({ plan: "studio", nextPlan: null });
    expect(planInForce("pro", {}, end)).toEqual({ plan: "pro", nextPlan: null });
  });
});

describe("scheduled end", () => {
  it("reads both cancel_at_period_end and the portal's cancel_at", () => {
    expect(endsScheduled({ cancel_at_period_end: true, cancel_at: null })).toBe(true);
    expect(endsScheduled({ cancel_at_period_end: false, cancel_at: 1_800_000_000 })).toBe(true);
    expect(endsScheduled({ cancel_at_period_end: false, cancel_at: null })).toBe(false);
  });
  it("takes the end back the way it was set", () => {
    expect(keepGoingParams({ cancel_at_period_end: true, cancel_at: 1 })).toEqual({ cancel_at_period_end: false });
    expect(keepGoingParams({ cancel_at_period_end: false, cancel_at: 1 })).toEqual({ cancel_at: "" });
    expect(keepGoingParams({ cancel_at_period_end: false, cancel_at: null })).toBeNull();
  });
});

describe("metadata filtering (shared Stripe account)", () => {
  it("finds the tag on sessions and subscriptions", () => {
    expect(appTagOf({ metadata: { app: "patronwire" } })).toBe("patronwire");
    expect(isOurs({ object: "checkout.session", metadata: { app: APP_TAG, userId: "u1" } })).toBe(true);
  });
  it("finds the tag on an invoice's subscription snapshot", () => {
    expect(isOurs({ object: "invoice", metadata: {}, parent: { subscription_details: { metadata: { app: "patronwire" } } } })).toBe(true);
    expect(isOurs({ object: "invoice", subscription_details: { metadata: { app: "patronwire" } } })).toBe(true);
  });
  it("ignores sibling apps and untagged objects", () => {
    expect(isOurs({ metadata: { app: "pickupchecker" } })).toBe(false);
    expect(isOurs({ metadata: {} })).toBe(false);
    expect(isOurs({ parent: { subscription_details: { metadata: { app: "restockwire" } } } })).toBe(false);
    expect(isOurs(null)).toBe(false);
    expect(isOurs("patronwire")).toBe(false);
  });
});

describe("payee display name", () => {
  it("comes from the backend whitelist only", () => {
    expect(payeeDisplayName()).toBe("PatronWire");
    expect(payeeDisplayName("patronwire")).toBe("PatronWire");
    expect(() => payeeDisplayName("evil")).toThrow();
    expect(() => payeeDisplayName("__proto__")).toThrow();
  });
});

describe("checkout metadata", () => {
  it("tags app, user, plan and interval", () => {
    expect(checkoutMetadata("user_1", "pro", "year")).toEqual({ app: "patronwire", userId: "user_1", plan: "pro", interval: "year" });
  });
});

describe("subscriptionRow (sync mapping)", () => {
  const end = 1_800_000_000;
  const base = (over: Partial<SubscriptionLike> = {}): SubscriptionLike => ({
    id: "sub_1",
    status: "active",
    metadata: { app: "patronwire", userId: "user_1", plan: "pro", interval: "month" },
    customer: "cus_1",
    cancel_at_period_end: false,
    cancel_at: null,
    items: { data: [{ current_period_end: end, price: { id: "price_pro_m", recurring: { interval: "month" } } }] },
    ...over,
  });

  it("maps a live subscription to the row we keep", () => {
    const r = subscriptionRow(base(), lookup);
    expect(r).toEqual({
      ok: true,
      row: {
        id: "sub_1",
        userId: "user_1",
        plan: "pro",
        interval: "month",
        status: "active",
        priceId: "price_pro_m",
        currentPeriodEnd: new Date(end * 1000),
        cancelAtPeriodEnd: false,
        nextPlan: null,
      },
    });
  });

  it("records a waiting downgrade and a portal cancellation", () => {
    const r = subscriptionRow(
      base({
        cancel_at: end,
        metadata: { app: "patronwire", userId: "user_1", plan: "scout", paid_plan: "pro", paid_until: String(end) },
        items: { data: [{ current_period_end: end, price: { id: "price_scout_m" } }] },
      }),
      lookup,
    );
    expect(r.ok && r.row).toMatchObject({ plan: "pro", nextPlan: "scout", cancelAtPeriodEnd: true, priceId: "price_scout_m" });
  });

  it("maps a yearly price", () => {
    const r = subscriptionRow(base({ items: { data: [{ current_period_end: end, price: { id: "price_studio_y" } }] } }), lookup);
    expect(r.ok && r.row).toMatchObject({ plan: "studio", interval: "year" });
  });

  it("skips other apps, missing users and unknown prices", () => {
    expect(subscriptionRow(base({ metadata: { app: "pickupchecker", userId: "user_1" } }), lookup)).toEqual({ ok: false, reason: "other_app" });
    expect(subscriptionRow(base({ metadata: { app: "patronwire" } }), lookup)).toEqual({ ok: false, reason: "no_user" });
    expect(subscriptionRow(base({ metadata: { app: "patronwire", userId: "u" }, items: { data: [{ price: { id: "price_x", unit_amount: 1 } }] } }), lookup)).toEqual({
      ok: false,
      reason: "unknown_price",
    });
  });

  it("reads the customer id whether expanded or not", () => {
    expect(customerIdOf({ customer: "cus_1" })).toBe("cus_1");
    expect(customerIdOf({ customer: { id: "cus_2" } })).toBe("cus_2");
    expect(customerIdOf({ customer: null })).toBeNull();
  });
});
