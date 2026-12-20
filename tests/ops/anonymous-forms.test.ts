import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The three routes anyone can reach that write the database (contact, removal requests, admin sign-in) refuse — they
 * do not let the request through — when the rate limiter cannot count.
 */

const h = vi.hoisted(() => ({
  limiterBroken: false,
  count: 0,
  inserts: [] as string[],
  bufferError: vi.fn(async () => {}),
  notify: vi.fn(async () => {}),
  logOps: vi.fn(async () => {}),
}));

vi.mock("@/lib/db", async () => {
  const schema = await vi.importActual<typeof import("@/lib/db/schema")>("@/lib/db/schema");
  const db = () => ({
    insert: (table: unknown) => {
      const isLimiter = table === schema.rateLimits;
      const chain = {
        values: () => {
          if (!isLimiter) h.inserts.push(table === schema.contactMessages ? "contact_messages" : table === schema.optOuts ? "opt_outs" : "other");
          return chain;
        },
        onConflictDoUpdate: () => chain,
        returning: async () => {
          if (isLimiter) {
            if (h.limiterBroken) throw new Error("terminating connection due to administrator command");
            return [{ count: ++h.count }];
          }
          return [{ id: 1 }];
        },
      };
      return chain;
    },
  });
  return { db, hasDatabase: () => true, schema };
});
vi.mock("@/lib/admin/errorBuffer", () => ({ bufferError: h.bufferError }));
vi.mock("@/lib/admin/notify", () => ({ notifyOwnerWithReply: h.notify }));
vi.mock("@/lib/ops", () => ({ logOps: h.logOps }));
vi.mock("@/lib/errors", async (orig) => ({ ...(await orig<typeof import("@/lib/errors")>()), recordError: vi.fn(async () => {}) }));

import { POST as contact } from "@/app/api/contact/route";
import { POST as remove } from "@/app/api/remove/route";
import { POST as login } from "@/app/api/admin/login/route";

let n = 0;
const ip = () => `198.51.100.${++n}`;
const json = (path: string, body: unknown) =>
  new Request(`https://patronwire.com${path}`, { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": ip() }, body: JSON.stringify(body) });

beforeEach(() => {
  h.limiterBroken = false;
  h.count = 0;
  h.inserts.length = 0;
  h.bufferError.mockClear();
  h.notify.mockClear();
  h.logOps.mockClear();
});

describe("contact form", () => {
  const body = { email: "reader@example.com", message: "A question about the data." };

  it("stores the message when the limiter works", async () => {
    const res = await contact(json("/api/contact", body));
    expect(res.status).toBe(200);
    expect(h.inserts).toEqual(["contact_messages"]);
  });

  it("answers 503 and stores nothing when the limiter cannot count", async () => {
    h.limiterBroken = true;
    const res = await contact(json("/api/contact", body));
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: string }).error).toBe("unavailable");
    expect(h.inserts).toEqual([]);
    expect(h.notify).not.toHaveBeenCalled();
    expect(h.bufferError).toHaveBeenCalledTimes(1);
  });
});

describe("removal request form", () => {
  const body = { url: "https://patronwire.com/creators/someone", email: "someone@example.com" };

  it("stores the request when the limiter works", async () => {
    const res = await remove(json("/api/remove", body));
    expect(res.status).toBe(200);
    expect(h.inserts).toEqual(["opt_outs"]);
  });

  it("answers 503 and stores nothing when the limiter cannot count", async () => {
    h.limiterBroken = true;
    const res = await remove(json("/api/remove", body));
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: string }).error).toBe("unavailable");
    expect(h.inserts).toEqual([]);
    expect(h.notify).not.toHaveBeenCalled();
  });
});

describe("admin sign-in", () => {
  const form = (password: string) => {
    const f = new FormData();
    f.set("password", password);
    return new Request("https://patronwire.com/api/admin/login", { method: "POST", headers: { "x-forwarded-for": ip() }, body: f });
  };

  it("does not even compare the password when the attempt limiter cannot count", async () => {
    vi.stubEnv("ADMIN_PASSWORD", "correct horse battery staple");
    vi.stubEnv("ADMIN_SESSION_SECRET", "x".repeat(40));
    try {
      h.limiterBroken = true;
      const res = await login(form("correct horse battery staple"));
      expect(res.status).toBe(303);
      expect(res.headers.get("location")).toContain("/admin/login?error=unavailable");
      expect(res.headers.get("set-cookie")).toBeNull();
      expect(h.logOps).not.toHaveBeenCalled();

      h.limiterBroken = false;
      const ok = await login(form("correct horse battery staple"));
      expect(ok.headers.get("location")).toBe("https://patronwire.com/admin");
      expect(ok.headers.get("set-cookie")).toContain("pw_admin=");
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
