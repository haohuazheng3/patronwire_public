/**
 * Contract: every topic the contact form can send passes /api/contact's validation (the form used to send display
 * labels, which the route's enum rejected with 400 on every submit). The route runs for real; the database is
 * reported missing, so a valid body ends in 503 "unavailable" and an invalid one in 400 — nothing is written.
 */
import { describe, expect, it, vi } from "vitest";
import { CONTACT_BACK, CONTACT_TOPICS, DEFAULT_CONTACT_TOPIC, contactResult } from "@/lib/public/contactTopics";

vi.mock("@/lib/db", () => ({
  hasDatabase: () => false,
  db: () => {
    throw new Error("the contract test must never touch the database");
  },
  schema: {},
}));
vi.mock("@/lib/rate-limit", () => ({ rateLimit: async () => true, rateLimitStrict: async () => "ok", clientIp: () => "203.0.113.7" }));
vi.mock("@/lib/errors", () => ({ errorMessage: (e: unknown) => String(e), recordError: async () => undefined }));
vi.mock("@/lib/admin/notify", () => ({ notifyOwnerWithReply: async () => false }));

const post = async (body: Record<string, unknown>) => {
  const { POST } = await import("@/app/api/contact/route");
  return POST(new Request("https://patronwire.com/api/contact", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
};

describe("contact form topics", () => {
  it("are unique, and the default is one of them", () => {
    const values = CONTACT_TOPICS.map((t) => t.value);
    expect(new Set(values).size).toBe(values.length);
    expect(values).toContain(DEFAULT_CONTACT_TOPIC);
  });

  it.each(CONTACT_TOPICS.map((t) => t.value))("the route accepts topic %s", async (topic) => {
    const r = await post({ email: "someone@example.com", topic, message: "A question about the data.", website: "" });
    expect(r.status).toBe(503); // past validation: only the (mocked-away) database is missing
  });

  it("the route still rejects a display label", async () => {
    const r = await post({ email: "someone@example.com", topic: "General question", message: "A question about the data." });
    expect(r.status).toBe(400);
  });

  it("a no-JS form post (urlencoded, with back) is answered with a 303 to the contact page, never a GET with fields", async () => {
    const { POST } = await import("@/app/api/contact/route");
    const form = new URLSearchParams({ back: CONTACT_BACK, email: "someone@example.com", topic: DEFAULT_CONTACT_TOPIC, message: "A question about the data.", website: "" });
    const r = await POST(new Request("https://patronwire.com/api/contact", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: form.toString() }));
    expect(r.status).toBe(303);
    const loc = r.headers.get("location") ?? "";
    expect(loc.startsWith("/contact?")).toBe(true);
    expect(loc).not.toContain("someone");
  });
});

describe("contactResult", () => {
  it("reads what the 303 appended", () => {
    expect(contactResult("?ok=1")).toEqual({ kind: "sent" });
    expect(contactResult("?error=rate_limited")).toEqual({ kind: "error", code: "rate_limited" });
    expect(contactResult("")).toBeNull();
    expect(contactResult("?utm_source=x")).toBeNull();
  });
});
