import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDb, type FakeDb } from "./fakeDb";

/**
 * A rule's webhook through the member APIs: who may set one (the plan gate, in the shape of every other plan limit),
 * what is stored, that the saved URL never comes back, and "Send test". The database is a recorder; no request
 * leaves (sendWebhook is a stub here, its own behaviour is tests/alerts/webhookSend.test.ts).
 */

const h = vi.hoisted(() => ({
  db: vi.fn(),
  user: vi.fn(async (): Promise<{ id: string; email: string } | null> => null),
  getEntitlements: vi.fn(),
  rateLimit: vi.fn(async (): Promise<boolean> => true),
  loadRules: vi.fn(async (): Promise<unknown[]> => []),
  sendWebhook: vi.fn(),
  bufferError: vi.fn(async () => {}),
}));

vi.mock("@/lib/db", async () => ({ db: h.db, hasDatabase: () => true, schema: await vi.importActual("@/lib/db/schema") }));
vi.mock("@/lib/auth", () => ({ sessionUser: h.user, ensureUser: h.user, unauthorized: () => Response.json({ error: "unauthorized" }, { status: 401 }) }));
vi.mock("@/lib/entitlements", () => ({ getEntitlements: h.getEntitlements, getUsage: async () => 0, consumeUsage: async () => true }));
vi.mock("@/lib/rate-limit", () => ({ rateLimit: h.rateLimit }));
vi.mock("@/lib/admin/errorBuffer", () => ({ bufferError: h.bufferError }));
vi.mock("@/lib/alerts/events", () => ({ loadEventViews: async () => new Map() }));
vi.mock("@/lib/alerts/member", async () => ({ ...(await vi.importActual<typeof import("@/lib/alerts/member")>("@/lib/alerts/member")), loadRules: h.loadRules }));
vi.mock("@/lib/alerts/webhookSend", () => ({ sendWebhook: h.sendWebhook }));

import { POST as createRule } from "@/app/api/rules/route";
import { PATCH as editRule } from "@/app/api/rules/[id]/route";
import { POST as testWebhook } from "@/app/api/rules/[id]/webhook-test/route";
import { EMPTY_FILTERS } from "@/lib/alerts/rules";

const MEMBER = { id: "user_a", email: "a@example.com" };
const SLACK = "https://hooks.slack.com/services/T000/B000/SECRETa1B2";
const saved = (over: Record<string, unknown> = {}) => ({
  id: "rl_1", userId: MEMBER.id, name: "My rule", filters: { ...EMPTY_FILTERS }, cadence: "instant", channels: ["push", "email", "webhook"], webhookUrl: SLACK,
  paused: false, active: true, lastMatchedAt: null, createdAt: new Date("2026-12-01T00:00:00Z"), updatedAt: new Date("2026-12-01T00:00:00Z"), ...over,
});

let fake: FakeDb;
/** What the routes read from alert_rules: the count for a create, the rule itself for an edit or a test. */
let stored: ReturnType<typeof saved> | null = null;
const onPlan = (plan: string) => h.getEntitlements.mockResolvedValue({ userId: MEMBER.id, plan });
const json = (method: string, path: string, body?: unknown) =>
  new Request(`https://patronwire.com${path}`, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
const ctx = (id = "rl_1") => ({ params: Promise.resolve({ id }) });
const create = (body: Record<string, unknown>) => createRule(json("POST", "/api/rules", { name: "My rule", filters: { ...EMPTY_FILTERS }, cadence: "instant", ...body }));
const edit = (body: Record<string, unknown>) => editRule(json("PATCH", "/api/rules/rl_1", body), ctx());
const test = (body?: unknown) => testWebhook(json("POST", "/api/rules/rl_1/webhook-test", body), ctx());

beforeEach(() => {
  stored = saved();
  fake = fakeDb((c) => {
    if (c.op === "select" && c.table === "alert_rules") return c.where?.params.includes("rl_1") ? (stored ? [stored] : []) : [{ n: 0 }];
    if (c.op === "insert" && c.table === "alert_rules") return [{ ...saved(), ...(c.values as Record<string, unknown>) }];
    return [];
  });
  for (const f of Object.values(h)) f.mockReset();
  h.db.mockImplementation(() => fake.db);
  h.user.mockResolvedValue(MEMBER);
  h.rateLimit.mockResolvedValue(true);
  h.loadRules.mockResolvedValue([]);
  h.sendWebhook.mockResolvedValue({ ok: true, status: 200, error: null, ms: 12 });
  onPlan("studio");
});

describe("POST /api/rules with a webhook", () => {
  it.each(["free", "scout", "pro"])("%s: 402 in the limit shape, naming the feature; nothing is stored", async (plan) => {
    onPlan(plan);
    const res = await create({ webhookUrl: SLACK });
    expect(res.status).toBe(402);
    expect(await res.json()).toEqual({ error: "limit", limit: 0, used: 0, plan, feature: "webhooks" });
    expect(fake.of("insert", "alert_rules")).toHaveLength(0);
  });

  it("Studio: stores the URL with the webhook channel, and answers with the host and a hint, never the URL", async () => {
    const res = await create({ webhookUrl: SLACK });
    expect(res.status).toBe(200);
    const [insert] = fake.of("insert", "alert_rules");
    expect(insert.values).toMatchObject({ userId: MEMBER.id, webhookUrl: SLACK, channels: ["push", "email", "webhook"] });
    const text = await res.text();
    expect(text).not.toContain("SECRET");
    expect(JSON.parse(text).rule.webhook).toEqual({ host: "hooks.slack.com", hint: "hooks.slack.com/…a1B2", kind: "slack", active: true, last: null });
  });

  it.each([
    "http://example.com/hook", "https://127.0.0.1/hook", "https://169.254.169.254/latest/meta-data/", "https://localhost/hook", "https://db.internal/hook",
    "https://[::1]/hook", "https://user:pw@example.com/hook", "https://example.com:8443/hook", `https://example.com/${"a".repeat(500)}`,
  ])("Studio: 400 for %s, and nothing is stored", async (webhookUrl) => {
    const res = await create({ webhookUrl });
    expect(res.status).toBe(400);
    expect((await res.json()).detail).toContain("webhook URL");
    expect(fake.of("insert", "alert_rules")).toHaveLength(0);
  });

  it("a rule without a webhook is created on any plan, with the two usual channels", async () => {
    onPlan("free");
    const res = await create({});
    expect(res.status).toBe(200);
    expect(fake.of("insert", "alert_rules")[0].values).toMatchObject({ webhookUrl: null, channels: ["push", "email"] });
    expect((await res.json()).rule.webhook).toBeNull();
  });
});

describe("PATCH /api/rules/[id] and the webhook", () => {
  it("Pro: cannot set one (402), and the rule is left alone", async () => {
    onPlan("pro");
    stored = saved({ webhookUrl: null, channels: ["push", "email"] });
    const res = await edit({ webhookUrl: SLACK });
    expect(res.status).toBe(402);
    expect(await res.json()).toMatchObject({ error: "limit", plan: "pro", feature: "webhooks" });
    expect(fake.of("update", "alert_rules")).toHaveLength(0);
  });

  it("any plan may remove one: the URL and the channel go together", async () => {
    onPlan("free");
    const res = await edit({ webhookUrl: null });
    expect(res.status).toBe(200);
    expect(fake.of("update", "alert_rules")[0].set).toMatchObject({ webhookUrl: null, channels: ["push", "email"] });
  });

  it("Studio: replaces the URL and keeps the channel on", async () => {
    const res = await edit({ webhookUrl: "https://discord.com/api/webhooks/1/abc" });
    expect(res.status).toBe(200);
    expect(fake.of("update", "alert_rules")[0].set).toMatchObject({ webhookUrl: "https://discord.com/api/webhooks/1/abc", channels: ["push", "email", "webhook"] });
  });

  it("an edit that does not mention the webhook does not touch it, on any plan", async () => {
    onPlan("free");
    const res = await edit({ name: "Renamed" });
    expect(res.status).toBe(200);
    const set = fake.of("update", "alert_rules")[0].set!;
    expect(set).toMatchObject({ name: "Renamed" });
    expect("webhookUrl" in set).toBe(false);
    expect("channels" in set).toBe(false);
  });

  it("Studio: a URL that is not allowed is a 400 and changes nothing", async () => {
    const res = await edit({ webhookUrl: "https://10.0.0.8/hook" });
    expect(res.status).toBe(400);
    expect(fake.of("update", "alert_rules")).toHaveLength(0);
  });
});

describe("POST /api/rules/[id]/webhook-test", () => {
  it("401 signed out, before any query", async () => {
    h.user.mockResolvedValue(null);
    const res = await test();
    expect(res.status).toBe(401);
    expect(h.db).not.toHaveBeenCalled();
    expect(h.sendWebhook).not.toHaveBeenCalled();
  });

  it("404 for a rule that is not the member's (the lookup is by rule id and member id)", async () => {
    stored = null;
    const res = await test();
    expect(res.status).toBe(404);
    expect(fake.of("select", "alert_rules")[0].where?.params).toEqual(expect.arrayContaining(["rl_1", MEMBER.id]));
    expect(h.sendWebhook).not.toHaveBeenCalled();
  });

  it.each(["free", "scout", "pro"])("%s: 402 naming the feature, and no request is made", async (plan) => {
    onPlan(plan);
    const res = await test();
    expect(res.status).toBe(402);
    expect(await res.json()).toEqual({ error: "limit", limit: 0, used: 0, plan, feature: "webhooks" });
    expect(h.sendWebhook).not.toHaveBeenCalled();
  });

  it("400 when the rule has no webhook", async () => {
    stored = saved({ webhookUrl: null, channels: ["push", "email"] });
    expect((await test()).status).toBe(400);
    stored = saved({ channels: ["push", "email"] });
    expect((await test()).status).toBe(400);
    expect(h.sendWebhook).not.toHaveBeenCalled();
  });

  it("429 past the hourly limit, and no request is made", async () => {
    h.rateLimit.mockResolvedValue(false);
    const res = await test();
    expect(res.status).toBe(429);
    expect(h.rateLimit).toHaveBeenCalledWith(`webhook-test:${MEMBER.id}`, 10, 3_600_000);
    expect(h.sendWebhook).not.toHaveBeenCalled();
  });

  it("posts the test message to the saved URL and reports the other side's status", async () => {
    h.sendWebhook.mockResolvedValue({ ok: true, status: 204, error: null, ms: 31 });
    const res = await test();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, status: 204, error: null, ms: 31 });
    expect(h.sendWebhook).toHaveBeenCalledTimes(1);
    const [url, body] = h.sendWebhook.mock.calls[0];
    expect(url).toBe(SLACK);
    expect(Object.keys(body)).toEqual(["text"]);
    expect(body.text).toContain("PatronWire is connected");
    expect(body.text).toContain("My rule");
  });

  it("a URL in the request is ignored: only the rule's own is ever requested", async () => {
    await test({ url: "https://evil.example/steal", webhookUrl: "https://169.254.169.254/" });
    expect(h.sendWebhook.mock.calls[0][0]).toBe(SLACK);
  });

  it("a refusal by the other side is a 200 that says so", async () => {
    h.sendWebhook.mockResolvedValue({ ok: false, status: 404, error: "HTTP 404", ms: 20 });
    const res = await test();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: false, status: 404, error: "HTTP 404" });
  });

  it("a saved URL that is no longer allowed is refused before any request", async () => {
    stored = saved({ webhookUrl: "https://192.168.1.5/hook" });
    const res = await test();
    expect(res.status).toBe(400);
    expect(h.sendWebhook).not.toHaveBeenCalled();
  });
});

describe("what the dashboard is told about a rule's webhook and the plan", () => {
  const member = () => vi.importActual<typeof import("@/lib/alerts/member")>("@/lib/alerts/member");

  it("ruleWebhookView: host, hint and kind; inactive on a plan without webhooks; nothing without a URL or the channel", async () => {
    const { ruleWebhookView } = await member();
    expect(ruleWebhookView({ webhookUrl: SLACK, channels: ["push", "webhook"] }, "studio", null)).toEqual({ host: "hooks.slack.com", hint: "hooks.slack.com/…a1B2", kind: "slack", active: true, last: null });
    expect(ruleWebhookView({ webhookUrl: SLACK, channels: ["push", "webhook"] }, "pro", null)).toMatchObject({ active: false });
    expect(ruleWebhookView({ webhookUrl: "https://discord.com/api/webhooks/1/abcdef", channels: ["webhook"] }, "studio", null)).toMatchObject({ kind: "discord", hint: "discord.com/…cdef" });
    expect(ruleWebhookView({ webhookUrl: null, channels: ["push", "webhook"] }, "studio", null)).toBeNull();
    expect(ruleWebhookView({ webhookUrl: SLACK, channels: ["push", "email"] }, "studio", null)).toBeNull();
  });

  it("loadRules: the latest delivery per webhook, read only when a rule has one, and never the URL", async () => {
    const { loadRules } = await member();
    const at = new Date("2026-12-20T14:00:00Z");
    fake = fakeDb((c) => {
      if (c.op === "select" && c.table === "alert_rules") return [saved(), saved({ id: "rl_2", webhookUrl: null, channels: ["push", "email"] })];
      if (c.op === "select" && c.table === "notifications") return [{ providerId: "rule:rl_1", status: "failed", error: "HTTP 404", createdAt: at }];
      return [];
    });
    h.db.mockImplementation(() => fake.db);
    const views = await loadRules(MEMBER.id, { plan: "studio" });
    expect(views.map((v) => v.webhook)).toEqual([
      { host: "hooks.slack.com", hint: "hooks.slack.com/…a1B2", kind: "slack", active: true, last: { status: "failed", at: at.toISOString(), error: "HTTP 404" } },
      null,
    ]);
    expect(JSON.stringify(views)).not.toContain("SECRET");
    const [lookup] = fake.of("select", "notifications");
    expect(lookup.where?.params).toEqual(expect.arrayContaining([MEMBER.id, "webhook", "rule:rl_1"]));
    expect(lookup.where?.params).not.toContain("rule:rl_2");

    fake = fakeDb((c) => (c.op === "select" && c.table === "alert_rules" ? [saved({ webhookUrl: null, channels: ["push", "email"] })] : []));
    h.db.mockImplementation(() => fake.db);
    await loadRules(MEMBER.id, { plan: "studio" });
    expect(fake.of("select", "notifications")).toHaveLength(0);
  });

  it("planView: the month's exports and whether webhooks are on, straight from the plan table", async () => {
    const { planView } = await member();
    const { PLANS } = await import("@/lib/plans");
    const usage = { rules: 0, brandFollows: 0, creatorFollows: 0, outlets: 0, deals: 0, exports: 3 };
    for (const plan of ["free", "scout", "pro", "studio"] as const) {
      const view = planView({ userId: MEMBER.id, plan, info: PLANS[plan], interval: null, status: null, subscriptionId: null, currentPeriodEnd: null, cancelAtPeriodEnd: false, compUntil: null }, usage, null);
      expect(view.limits.exports).toBe(PLANS[plan].limits.exportsPerMonth);
      expect(view.limits.webhooks).toBe(PLANS[plan].limits.webhooks);
      expect(view.usage.exports).toBe(3);
    }
    // What the plan page promises, so a change there is a change here on purpose.
    expect(["free", "scout", "pro", "studio"].map((p) => PLANS[p as "free"].limits.exportsPerMonth)).toEqual([0, 0, 10, 50]);
    expect(["free", "scout", "pro", "studio"].map((p) => PLANS[p as "free"].limits.webhooks)).toEqual([false, false, false, true]);
  });
});
