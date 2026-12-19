import { describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { CHECKOUT_KEY_WINDOW_MS, REUSE_MIN_LEFT_SEC, checkoutIdempotencyKey, checkoutSessionParams, triageSessions, type SessionLike } from "@/lib/billing/checkout";
import { pickLiveSubscription, type PriceLookup } from "@/lib/billing/core";
import { mergeStatus, mergeStatusSql } from "@/lib/billing/status";
import { subscriptions } from "@/lib/db/schema";

const lookup: PriceLookup = (plan, interval) => `price_${plan}_${interval}`;

describe("checkout session params", () => {
  const params = checkoutSessionParams({ userId: "user_1", customerId: "cus_1", pick: { plan: "pro", interval: "year" }, site: "https://patronwire.com", lookup });

  it("lets a 100%-off promotion code through without a card (paid checkouts still collect one)", () => {
    expect(params.mode).toBe("subscription");
    expect(params.allow_promotion_codes).toBe(true);
    expect(params.payment_method_collection).toBe("if_required");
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

  it("leaves other apps' and other users' sessions, and expired ones, alone", () => {
    const t = triageSessions(
      [ours({ id: "cs_other_app", app: "pickupchecker", plan: "pro" }), ours({ id: "cs_other_user", userId: "user_2" }), ours({ id: "cs_gone", status: "expired" })],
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
