import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { codeDigits, looksLikeEmail, normalizeEmail, parsePendingSignIn, safeNext, signInHref, withSignIn, withoutSignIn, SIGNIN_RESUME_MS } from "@/components/auth/signInState";
import { TRIAL_DAYS } from "@/components/auth/trial";
import { REVERSE_TRIAL_DAYS } from "@/lib/plans";
import { clerkCode, clerkMessage, isAlreadySignedIn, isUnknownAddress, needsNewCode, CLERK_COPY } from "@/lib/clerkError";
import { safePath } from "@/lib/billing/http";

describe("safeNext (where the sheet sends you after signing in)", () => {
  it("keeps same-origin paths with their query and hash", () => {
    expect(safeNext("/dashboard")).toBe("/dashboard");
    expect(safeNext("/pricing?plan=pro&interval=year")).toBe("/pricing?plan=pro&interval=year");
    expect(safeNext("/brands/acme#programs")).toBe("/brands/acme#programs");
  });
  it("rejects anything that could leave the site", () => {
    for (const bad of ["https://evil.example/", "//evil.example/x", "/\\evil.example", "javascript:alert(1)", "dashboard", "", "/\u0000x", "/x\ny"]) {
      expect(safeNext(bad)).toBeNull();
    }
    expect(safeNext(null)).toBeNull();
    expect(safeNext(undefined)).toBeNull();
    expect(safeNext(`/${"a".repeat(600)}`)).toBeNull();
  });
  it("never sends you back into the sheet", () => {
    expect(safeNext("/pricing?signin=1&next=%2Fdashboard&plan=pro")).toBe("/pricing?plan=pro");
  });
  it("rejects paths that only become protocol-relative once the URL parser has folded their dot segments", () => {
    for (const bad of ["/.//evil.com", "/..//evil.com", "/%2e//evil.com", "/%2E%2e//evil.com", "/./\\evil.com", "/a/..//evil.com", "/a/%2e%2e//evil.com", "/././/evil.com/x?y=1#z", "/.//evil.com?signin=1"]) {
      expect(safeNext(bad), bad).toBeNull();
    }
  });
  it("whatever it returns stays on this site when read as an address again", () => {
    const inputs = ["/pricing?plan=pro&interval=month", "/dashboard#x", "/a//b", "/a/./b/../c", "/brands/acme?q=%2F%2Fevil.com", "/checkout/success?session_id=cs_test_1", "/x#//evil.com"];
    for (const input of inputs) {
      const out = safeNext(input);
      expect(out, input).not.toBeNull();
      expect(out!.startsWith("/") && !out!.startsWith("//") && !out!.includes("\\"), input).toBe(true);
      expect(new URL(out!, "https://patronwire.com").origin, input).toBe("https://patronwire.com");
    }
    expect(safeNext("/pricing?plan=pro&interval=month")).toBe("/pricing?plan=pro&interval=month");
    expect(safeNext("/pricing?plan=pro&interval=month&promo=LAUNCH20")).toBe("/pricing?plan=pro&interval=month&promo=LAUNCH20");
    expect(safeNext("/dashboard#x")).toBe("/dashboard#x");
    expect(safeNext("/a/./b/../c")).toBe("/a/c");
  });
});

describe("sign-in links", () => {
  it("opens the sheet over the current page, carrying next", () => {
    expect(signInHref()).toBe("?signin=1");
    expect(signInHref("/pricing?plan=pro&interval=month")).toBe("?signin=1&next=%2Fpricing%3Fplan%3Dpro%26interval%3Dmonth");
    expect(signInHref("https://evil.example")).toBe("?signin=1");
  });
  it("adds and removes the sheet's parameters, keeping the rest", () => {
    expect(withSignIn("/brands?q=nord", "/dashboard")).toBe("/brands?q=nord&signin=1&next=%2Fdashboard");
    expect(withoutSignIn("/brands?q=nord&signin=1&next=%2Fdashboard#top")).toBe("/brands?q=nord#top");
    expect(withoutSignIn("https://patronwire.com/?signin=1")).toBe("/");
  });
  it("never carries an off-site next, and never hands history a protocol-relative path", () => {
    expect(signInHref("/.//evil.com")).toBe("?signin=1");
    expect(withSignIn("/pricing", "/a/..//evil.com")).toBe("/pricing?signin=1");
    expect(withSignIn("https://patronwire.com//evil.com/x?y=1")).toBe("/evil.com/x?y=1&signin=1");
    expect(withoutSignIn("https://patronwire.com//evil.com?signin=1")).toBe("/evil.com");
  });
});

describe("safePath (where the billing portal sends you back)", () => {
  it("keeps paths on this site", () => {
    expect(safePath("/dashboard?tab=plan")).toBe("/dashboard?tab=plan");
    expect(safePath("/pricing#plan-pro")).toBe("/pricing#plan-pro");
  });
  it("rejects anything that is, or normalises to, another host", () => {
    for (const bad of ["https://evil.com/", "//evil.com", "/\\evil.com", "/.//evil.com", "/..//evil.com", "/%2e//evil.com", "/a/..//evil.com", "/x\ny", "dashboard", "", null, 7, `/${"a".repeat(600)}`]) {
      expect(safePath(bad), String(bad)).toBeNull();
    }
  });
});

describe("pending sign-in (resume after the code email)", () => {
  const now = 1_800_000_000_000;
  const raw = (o: object) => JSON.stringify(o);
  it("comes back within the code's lifetime", () => {
    expect(parsePendingSignIn(raw({ at: now - 60_000, email: "a@b.co", mode: "signup", next: "/pricing?plan=pro" }), now)).toEqual({
      at: now - 60_000,
      email: "a@b.co",
      mode: "signup",
      next: "/pricing?plan=pro",
    });
  });
  it("is dropped when expired, malformed or pointing off-site", () => {
    expect(parsePendingSignIn(raw({ at: now - SIGNIN_RESUME_MS, email: "a@b.co", mode: "signin" }), now)).toBeNull();
    expect(parsePendingSignIn(raw({ at: now, email: "nope", mode: "signin" }), now)).toBeNull();
    expect(parsePendingSignIn(raw({ at: now, email: "a@b.co", mode: "admin" }), now)).toBeNull();
    expect(parsePendingSignIn("{", now)).toBeNull();
    expect(parsePendingSignIn(null, now)).toBeNull();
    expect(parsePendingSignIn(raw({ at: now, email: "a@b.co", mode: "signin", next: "//evil.example" }), now)?.next).toBeUndefined();
  });
});

describe("input helpers", () => {
  it("reads the code from typing, autofill and pasted emails", () => {
    expect(codeDigits("123456")).toBe("123456");
    expect(codeDigits("123 456")).toBe("123456");
    expect(codeDigits("Your PatronWire code is 482913. It expires in 10 minutes.")).toBe("482913");
    expect(codeDigits("12a")).toBe("12");
    expect(codeDigits("12345678")).toBe("123456");
  });
  it("normalizes and checks email addresses", () => {
    expect(normalizeEmail("  Jo@Example.COM ")).toBe("jo@example.com");
    expect(looksLikeEmail("jo@example.com")).toBe(true);
    expect(looksLikeEmail("jo@example")).toBe(false);
    expect(looksLikeEmail("jo example.com")).toBe(false);
  });
});

describe("Clerk errors → friendly copy", () => {
  const apiError = (code: string, longMessage = "Clerk said so") => ({ code: "api_response_error", message: "x", errors: [{ code, longMessage }] });
  it("reads the cause from errors[0], not the wrapper's code", () => {
    expect(clerkCode(apiError("form_code_incorrect"))).toBe("form_code_incorrect");
    expect(clerkMessage(apiError("form_code_incorrect"))).toBe(CLERK_COPY.form_code_incorrect);
  });
  it("covers wrong code, expired, too many attempts, rate limits and bad email", () => {
    expect(clerkMessage(apiError("verification_expired"))).toMatch(/expired/i);
    expect(clerkMessage(apiError("verification_failed"))).toMatch(/new one/i);
    expect(clerkMessage(apiError("too_many_requests"))).toMatch(/wait/i);
    expect(clerkMessage(apiError("rate_limit_exceeded"))).toMatch(/wait/i);
    expect(clerkMessage(apiError("form_param_format_invalid"))).toMatch(/valid email/i);
    expect(clerkMessage(apiError("captcha_unavailable"))).toMatch(/security check/i);
  });
  it("falls back to Clerk's sentence, then to ours", () => {
    expect(clerkMessage(apiError("something_new", "Clerk's own words."))).toBe("Clerk's own words.");
    expect(clerkMessage({}, "Fallback.")).toBe("Fallback.");
    expect(clerkMessage(new TypeError("Failed to fetch"))).toBe(CLERK_COPY.network_error);
  });
  it("classifies the flow-changing errors", () => {
    expect(isUnknownAddress(apiError("form_identifier_not_found"))).toBe(true);
    expect(isUnknownAddress(apiError("form_code_incorrect", "Incorrect code"))).toBe(false);
    expect(needsNewCode(apiError("verification_expired"))).toBe(true);
    expect(needsNewCode(apiError("form_code_incorrect"))).toBe(false);
    expect(isAlreadySignedIn(apiError("session_exists"))).toBe(true);
  });
});

describe("trial length", () => {
  it("the client constant is lib/plans.ts REVERSE_TRIAL_DAYS, re-exported by lib/auth.ts", () => {
    expect(TRIAL_DAYS).toBe(REVERSE_TRIAL_DAYS);
    const src = readFileSync(fileURLToPath(new URL("../../src/lib/auth.ts", import.meta.url)), "utf8");
    expect(src).toMatch(/export \{ REVERSE_TRIAL_DAYS \}/);
  });
});
