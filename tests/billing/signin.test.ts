import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { codeDigits, looksLikeEmail, normalizeEmail, parsePendingSignIn, safeNext, signInHref, withSignIn, withoutSignIn, SIGNIN_RESUME_MS } from "@/components/auth/signInState";
import { TRIAL_DAYS } from "@/components/auth/trial";
import { REVERSE_TRIAL_DAYS } from "@/lib/plans";
import { clerkCode, clerkMessage, isAlreadySignedIn, isUnknownAddress, needsNewCode, CLERK_COPY } from "@/lib/clerkError";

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
