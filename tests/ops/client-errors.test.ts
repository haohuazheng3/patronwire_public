import { describe, expect, it } from "vitest";
import { MemoryLimiter, parseClientError, routeOf, sameOrigin } from "@/lib/admin/clientErrors";

describe("parseClientError", () => {
  it("accepts a report and truncates every field", () => {
    const r = parseClientError({ message: "x".repeat(900), stack: "s".repeat(9000), url: "https://patronwire.com/brands/notion", kind: "global error!", digest: "d".repeat(100) });
    expect(r).not.toBeNull();
    expect(r!.message).toHaveLength(500);
    expect(r!.stack).toHaveLength(4000);
    expect(r!.kind).toBe("global_error_");
    expect(r!.digest).toHaveLength(64);
  });

  it("rejects non-objects, missing messages and known noise", () => {
    expect(parseClientError(null)).toBeNull();
    expect(parseClientError("boom")).toBeNull();
    expect(parseClientError({ message: "   " })).toBeNull();
    expect(parseClientError({ message: "Script error." })).toBeNull();
    expect(parseClientError({ message: "ResizeObserver loop completed with undelivered notifications." })).toBeNull();
    expect(parseClientError({ message: "TypeError: x", stack: "at chrome-extension://abc/content.js:1:1" })).toBeNull();
  });

  it("defaults the kind", () => {
    expect(parseClientError({ message: "TypeError: x is undefined" })?.kind).toBe("error");
  });
});

describe("routeOf groups by first path segment", () => {
  it.each([
    ["https://patronwire.com/brands/notion", "/brands"],
    ["https://patronwire.com/", "/"],
    ["/dashboard/rules?x=1", "/dashboard"],
    [null, "/"],
    ["::not a url::", "/::not%20a%20url::"],
  ])("%s → %s", (url, route) => {
    expect(routeOf(url)).toBe(route);
  });
});

describe("sameOrigin", () => {
  it("compares Origin (or Referer) host with the request Host", () => {
    expect(sameOrigin("https://patronwire.com", null, "patronwire.com")).toBe(true);
    expect(sameOrigin(null, "https://patronwire.com/brands", "patronwire.com")).toBe(true);
    expect(sameOrigin("https://evil.example", null, "patronwire.com")).toBe(false);
    expect(sameOrigin(null, null, "patronwire.com")).toBe(false);
    expect(sameOrigin("garbage", null, "patronwire.com")).toBe(false);
  });
});

describe("MemoryLimiter", () => {
  it("allows `limit` hits per window per key, then resets", () => {
    const l = new MemoryLimiter(2, 1000);
    expect(l.allow("a", 0)).toBe(true);
    expect(l.allow("a", 10)).toBe(true);
    expect(l.allow("a", 20)).toBe(false);
    expect(l.allow("b", 20)).toBe(true);
    expect(l.allow("a", 1001)).toBe(true);
  });

  it("stays bounded in memory", () => {
    const l = new MemoryLimiter(1, 60_000, 3);
    for (let i = 0; i < 10; i++) expect(l.allow(`k${i}`, 0)).toBe(true);
  });
});
