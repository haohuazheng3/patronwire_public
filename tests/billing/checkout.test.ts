import { describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import {
  CHECKOUT_KEY_WINDOW_MS,
  REUSE_MIN_LEFT_SEC,
  allowedPromo,
  checkoutIdempotencyKey,
  checkoutSessionParams,
  purchaseFacts,
  sessionVerdict,
  triageSessions,
  type SessionLike,
} from "@/lib/billing/checkout";
import { pickLiveSubscription, type PriceLookup } from "@/lib/billing/core";
import { mergeStatus, mergeStatusSql } from "@/lib/billing/status";
import { subscriptions } from "@/lib/db/schema";

const lookup: PriceLookup = (plan, interval) => `price_${plan}_${interval}`;

describe("checkout session params", () => {
  const params = checkoutSessionParams({ userId: "user_1", customerId: "cus_1", pick: { plan: "pro", interval: "year" }, site: "https://patronwire.com", lookup });

  it("never opens Checkout's own promotion-code box: the shared account's codes would all work", () => {
    expect(params.mode).toBe("subscription");
    expect("allow_promotion_codes" in params).toBe(false);
    expect("discounts" in params).toBe(false);
    // A $0 first invoice (a listed 100%-off code) asks for no card; every paid checkout still collects one.
    expect(params.payment_method_collection).toBe("if_required");
  });

  it("attaches a listed promotion code as a discount, and remembers it on the session", () => {
    const withPromo = checkoutSessionParams({
      userId: "user_1",
      customerId: "cus_1",
      pick: { plan: "pro", interval: "year" },
      site: "https://patronwire.com",
      lookup,
      promo: { code: "LAUNCH20", id: "promo_123" },
    });
    expect(withPromo.discounts).toEqual([{ promotion_code: "promo_123" }]);
    // Stripe refuses a session that sets both.
    expect("allow_promotion_codes" in withPromo).toBe(false);
    expect(withPromo.metadata).toEqual({ app: "patronwire", userId: "user_1", plan: "pro", interval: "year", promo: "LAUNCH20" });
    expect(withPromo.subscription_data?.metadata).toEqual({ app: "patronwire", userId: "user_1", plan: "pro", interval: "year" });
    expect(withPromo.cancel_url).toBe("https://patronwire.com/pricing?canceled=1&promo=LAUNCH20");
  });

  it("charges the configured price, tagged for the shared account", () => {
    expect(params.line_items).toEqual([{ price: "price_pro_year", quantity: 1 }]);
    expect(params.customer).toBe("cus_1");
    expect(params.client_reference_id).toBe("user_1");
    expect(params.metadata).toEqual({ app: "patronwire", userId: "user_1", plan: "pro", interval: "year" });
    expect(params.subscription_data?.metadata).toEqual(params.metadata);
    expect(params.success_url).toBe("https://patronwire.com/checkout/success?session_id={CHECKOUT_SESSION_ID}");
    expect(params.cancel_url).toBe("https://patronwire.com/pricing?canceled=1");
  });
});

describe("promotion codes: only the site's own list", () => {
  const list = ["LAUNCH20", "Creator50"];
  it("accepts a listed code, whatever its case, in the list's spelling", () => {
    expect(allowedPromo("LAUNCH20", list)).toBe("LAUNCH20");
    expect(allowedPromo("launch20", list)).toBe("LAUNCH20");
    expect(allowedPromo("  creator50 ", list)).toBe("Creator50");
  });
  it("drops every other code: a sibling product's, a guess, a non-string", () => {
    for (const bad of ["INTERNALTEST100", "LAUNCH2", "LAUNCH200", "", "   ", null, undefined, 20, ["LAUNCH20"], { code: "LAUNCH20" }, "x".repeat(65)]) {
      expect(allowedPromo(bad, list), String(bad)).toBeNull();
    }
  });
  it("accepts nothing when the list is empty (the default)", () => {
    expect(allowedPromo("LAUNCH20", [])).toBeNull();
    expect(allowedPromo("", [])).toBeNull();
  });
});

describe("what a Checkout Session unlocks (success page)", () => {
  const mine = (over: Record<string, unknown> = {}) => ({
    status: "complete",
    payment_status: "paid",
    metadata: { app: "patronwire", userId: "user_1", plan: "pro", interval: "month" },
    client_reference_id: "user_1",
    ...over,
  });
  it("unlocks only a completed session that Stripe says is paid, or had nothing due", () => {
    expect(sessionVerdict(mine(), "user_1")).toBe("paid");
    expect(sessionVerdict(mine({ payment_status: "no_payment_required" }), "user_1")).toBe("paid");
  });
  it("a completed session without a confirmed payment unlocks nothing", () => {
    expect(sessionVerdict(mine({ payment_status: "unpaid" }), "user_1")).toBe("unpaid");
    expect(sessionVerdict(mine({ payment_status: null }), "user_1")).toBe("unpaid");
    expect(sessionVerdict(mine({ payment_status: undefined }), "user_1")).toBe("unpaid");
    expect(sessionVerdict(mine({ payment_status: "something_new" }), "user_1")).toBe("unpaid");
  });
  it("an open session is not a payment, even with payment_status paid in the object", () => {
    expect(sessionVerdict(mine({ status: "open", payment_status: "unpaid" }), "user_1")).toBe("open");
    expect(sessionVerdict(mine({ status: "open", payment_status: "paid" }), "user_1")).toBe("open");
    expect(sessionVerdict(mine({ status: null }), "user_1")).toBe("open");
  });
  it("an expired session is an old link", () => {
    expect(sessionVerdict(mine({ status: "expired", payment_status: "unpaid" }), "user_1")).toBe("expired");
  });
  it("another person's or another app's session is never read further", () => {
    expect(sessionVerdict(mine(), "user_2")).toBe("invalid");
    expect(sessionVerdict(mine({ metadata: { app: "otherapp", userId: "user_1" } }), "user_1")).toBe("invalid");
    expect(sessionVerdict(mine({ metadata: null }), "user_1")).toBe("invalid");
    expect(sessionVerdict(mine({ metadata: { app: "patronwire" }, client_reference_id: null }), "")).toBe("invalid");
    // The owner can also come from client_reference_id when the metadata has no userId.
    expect(sessionVerdict(mine({ metadata: { app: "patronwire" } }), "user_1")).toBe("paid");
  });
});

describe("what a session charged (analytics purchase event)", () => {
  const fallback = { plan: "scout", interval: "year" } as const;
  it("reports Stripe's amount in integer cents, the currency in lower case, and the plan the session was for", () => {
    expect(purchaseFacts({ amount_total: 2000, currency: "USD", metadata: { plan: "pro", interval: "month" } }, fallback)).toEqual({ amount: 2000, currency: "usd", item: "pro_month" });
    expect(purchaseFacts({ amount_total: 30000, currency: "usd", metadata: { plan: "studio", interval: "year" } }, fallback)).toEqual({ amount: 30000, currency: "usd", item: "studio_year" });
  });
  it("a 100%-off checkout is a purchase of 0, not a missing one", () => {
    expect(purchaseFacts({ amount_total: 0, currency: "usd", metadata: { plan: "pro", interval: "month" } }, fallback)).toEqual({ amount: 0, currency: "usd", item: "pro_month" });
  });
  it("falls back to the subscription's plan when the session names none", () => {
    expect(purchaseFacts({ amount_total: 10000, currency: "usd", metadata: {} }, fallback)?.item).toBe("scout_year");
    expect(purchaseFacts({ amount_total: 10000, currency: "usd" }, fallback)?.item).toBe("scout_year");
  });
  it("reports nothing rather than a made-up amount or currency", () => {
    expect(purchaseFacts({ amount_total: null, currency: "usd" }, fallback)).toBeNull();
    expect(purchaseFacts({ currency: "usd" }, fallback)).toBeNull();
    expect(purchaseFacts({ amount_total: 19.99, currency: "usd" }, fallback)).toBeNull();
    expect(purchaseFacts({ amount_total: -1, currency: "usd" }, fallback)).toBeNull();
    expect(purchaseFacts({ amount_total: 2000, currency: null }, fallback)).toBeNull();
    expect(purchaseFacts({ amount_total: 2000, currency: "dollars" }, fallback)).toBeNull();
  });
});

describe("open checkout sessions (no two payable at once)", () => {
  const now = 1_800_000_000;
  const ours = (over: Partial<SessionLike> & { plan?: string; interval?: string; userId?: string; app?: string } = {}): SessionLike => ({
    id: over.id ?? "cs_1",
    status: over.status ?? "open",
    url: over.url === undefined ? "https://checkout.stripe.com/c/pay/cs_1" : over.url,
    expires_at: over.expires_at ?? now + 20 * 3600,
    metadata: { app: over.app ?? "patronwire", userId: over.userId ?? "user_1", plan: over.plan ?? "scout", interval: over.interval ?? "month" },
    subscription: over.subscription ?? null,
  });

  it("reuses an open session for the same plan and interval", () => {
    const t = triageSessions([ours()], "user_1", { plan: "scout", interval: "month" }, now);
    expect(t).toEqual({ reuse: { id: "cs_1", url: "https://checkout.stripe.com/c/pay/cs_1" }, expire: [], completed: [] });
  });

  it("expires an open session for another plan or interval before a new one opens", () => {
    const t = triageSessions([ours({ id: "cs_a" }), ours({ id: "cs_b", plan: "studio" }), ours({ id: "cs_c", interval: "year" })], "user_1", { plan: "studio", interval: "month" }, now);
    expect(t.reuse?.id).toBe("cs_b");
    expect(t.expire.sort()).toEqual(["cs_a", "cs_c"]);
  });

  it("does not reuse a session about to lapse, or a second copy of the same plan", () => {
    const soon = ours({ id: "cs_soon", expires_at: now + REUSE_MIN_LEFT_SEC - 1 });
    expect(triageSessions([soon], "user_1", { plan: "scout", interval: "month" }, now)).toEqual({ reuse: null, expire: ["cs_soon"], completed: [] });
    const t = triageSessions([ours({ id: "cs_1" }), ours({ id: "cs_2" })], "user_1", { plan: "scout", interval: "month" }, now);
    expect(t.reuse?.id).toBe("cs_1");
    expect(t.expire).toEqual(["cs_2"]);
  });

  it("lists completed sessions with a subscription (maybe paid while the webhook is late)", () => {
    const t = triageSessions(
      [ours({ id: "cs_done", status: "complete", subscription: "sub_1" }), ours({ id: "cs_obj", status: "complete", subscription: { id: "sub_2" } }), ours({ id: "cs_nosub", status: "complete" })],
      "user_1",
      { plan: "pro", interval: "month" },
      now,
    );
    expect(t.completed).toEqual([
      { id: "cs_done", subscriptionId: "sub_1" },
      { id: "cs_obj", subscriptionId: "sub_2" },
    ]);
    expect(t.expire).toEqual([]);
  });

  it("reuses an open session only for the same promotion code", () => {
    const plain = ours({ id: "cs_plain" });
    const coded: SessionLike = { ...ours({ id: "cs_coded" }), metadata: { app: "patronwire", userId: "user_1", plan: "scout", interval: "month", promo: "LAUNCH20" } };
    const pick = { plan: "scout", interval: "month" } as const;
    // Asking with a code: the full-price session is replaced, not handed out again.
    expect(triageSessions([plain], "user_1", pick, now, "LAUNCH20")).toEqual({ reuse: null, expire: ["cs_plain"], completed: [] });
    // Asking without one: the discounted session is replaced too.
    expect(triageSessions([coded], "user_1", pick, now)).toEqual({ reuse: null, expire: ["cs_coded"], completed: [] });
    expect(triageSessions([coded], "user_1", pick, now, "OTHER")).toEqual({ reuse: null, expire: ["cs_coded"], completed: [] });
    expect(triageSessions([plain, coded], "user_1", pick, now, "LAUNCH20")).toEqual({ reuse: { id: "cs_coded", url: "https://checkout.stripe.com/c/pay/cs_1" }, expire: ["cs_plain"], completed: [] });
  });

  it("leaves other apps' and other users' sessions, and expired ones, alone", () => {
    const t = triageSessions(
      [ours({ id: "cs_other_app", app: "otherapp", plan: "pro" }), ours({ id: "cs_other_user", userId: "user_2" }), ours({ id: "cs_gone", status: "expired" })],
      "user_1",
      { plan: "pro", interval: "month" },
      now,
    );
    expect(t).toEqual({ reuse: null, expire: [], completed: [] });
  });
});

describe("checkout idempotency key", () => {
  const t0 = 1_800_000_000_000;
  const scout = { plan: "scout", interval: "month" } as const;

  it("is the same for two requests for the same plan at the same moment", () => {
    expect(checkoutIdempotencyKey("user_1", "cus_1", scout, [], t0)).toBe(checkoutIdempotencyKey("user_1", "cus_1", scout, [], t0 + 1000));
    expect(checkoutIdempotencyKey("user_1", "cus_1", scout, ["cs_b", "cs_a"], t0)).toBe(checkoutIdempotencyKey("user_1", "cus_1", scout, ["cs_a", "cs_b"], t0));
  });

  it("changes with the plan, the interval, the customer, the window and the sessions just expired", () => {
    const k = checkoutIdempotencyKey("user_1", "cus_1", scout, [], t0);
    expect(checkoutIdempotencyKey("user_1", "cus_1", { plan: "pro", interval: "month" }, [], t0)).not.toBe(k);
    expect(checkoutIdempotencyKey("user_1", "cus_1", { plan: "scout", interval: "year" }, [], t0)).not.toBe(k);
    expect(checkoutIdempotencyKey("user_1", "cus_2", scout, [], t0)).not.toBe(k);
    expect(checkoutIdempotencyKey("user_1", "cus_1", scout, [], t0 + CHECKOUT_KEY_WINDOW_MS)).not.toBe(k);
    // Scout → Studio (expires Scout's session) → Scout again: a fresh session, not Stripe replaying the expired one.
    expect(checkoutIdempotencyKey("user_1", "cus_1", scout, ["cs_studio"], t0)).not.toBe(k);
  });

  it("changes with the promotion code (Stripe refuses a key sent again with other parameters)", () => {
    const k = checkoutIdempotencyKey("user_1", "cus_1", scout, [], t0);
    const coded = checkoutIdempotencyKey("user_1", "cus_1", scout, [], t0, "LAUNCH20");
    expect(coded).not.toBe(k);
    expect(checkoutIdempotencyKey("user_1", "cus_1", scout, [], t0, "OTHER")).not.toBe(coded);
    expect(checkoutIdempotencyKey("user_1", "cus_1", scout, [], t0 + 1000, "LAUNCH20")).toBe(coded);
    expect(checkoutIdempotencyKey("user_1", "cus_1", scout, [], t0, null)).toBe(k);
  });

  it("fits Stripe's 255-character limit", () => {
    const many = Array.from({ length: 20 }, (_, i) => `cs_live_${"a".repeat(58)}${i}`);
    expect(checkoutIdempotencyKey(`user_${"x".repeat(40)}`, `cus_${"y".repeat(20)}`, { plan: "studio", interval: "year" }, many, t0).length).toBeLessThan(255);
  });
});

describe("two live subscriptions for one person", () => {
  const at = (s: string) => new Date(s);
  it("the highest plan decides, not whichever renewed last", () => {
    const rows = [
      { id: "sub_scout", plan: "scout", updatedAt: at("2026-12-10") },
      { id: "sub_studio", plan: "studio", updatedAt: at("2026-11-01") },
      { id: "sub_pro", plan: "pro", updatedAt: at("2026-12-01") },
    ];
    expect(pickLiveSubscription(rows)?.id).toBe("sub_studio");
  });
  it("the most recently updated breaks a tie; none is null", () => {
    const rows = [
      { id: "old", plan: "pro", updatedAt: at("2026-01-01") },
      { id: "new", plan: "pro", updatedAt: at("2026-06-01") },
    ];
    expect(pickLiveSubscription(rows)?.id).toBe("new");
    expect(pickLiveSubscription([])).toBeNull();
  });
});

describe("status merge in SQL (atomic terminal guard)", () => {
  it("is applied by Postgres against the stored row in the upsert", () => {
    const q = drizzle
      .mock()
      .insert(subscriptions)
      .values({ id: "sub_1", userId: "user_1", plan: "pro", interval: "month", status: "active" })
      .onConflictDoUpdate({ target: subscriptions.id, set: { status: mergeStatusSql(subscriptions.status, "active") } })
      .toSQL();
    expect(q.sql).toContain(
      `"status" = CASE WHEN "subscriptions"."status" in ($`,
    );
    expect(q.sql).toMatch(/THEN "subscriptions"\."status" WHEN \$\d+::text = 'incomplete' AND "subscriptions"\."status" <> 'incomplete' THEN "subscriptions"\."status" ELSE \$\d+::text END/);
    expect(q.params).toEqual(expect.arrayContaining(["canceled", "incomplete_expired", "active"]));
  });

  it("matches mergeStatus, the rule it encodes", () => {
    expect(mergeStatus("canceled", "active")).toBe("canceled");
    expect(mergeStatus("incomplete_expired", "active")).toBe("incomplete_expired");
    expect(mergeStatus("active", "incomplete")).toBe("active");
    expect(mergeStatus("active", "canceled")).toBe("canceled");
    expect(mergeStatus(null, "incomplete")).toBe("incomplete");
  });
});
