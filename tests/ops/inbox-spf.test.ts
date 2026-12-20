import { describe, expect, it } from "vitest";
import { spfVerdict } from "@/lib/admin/inboxAuth";

describe("SPF verdict of a test-inbox message", () => {
  it("takes the envelope sender's result from Received-SPF", () => {
    // The message that exposed it: Authentication-Results said spf=none (HELO), Received-SPF said pass.
    expect(spfVerdict({ "received-spf": "pass (mx.cloudflare.net: domain of bounces+1@clkmail.patronwire.com designates 1.2.3.4 as permitted sender)" }, "none")).toBe("pass");
    expect(spfVerdict({ "received-spf": "SoftFail (mx.cloudflare.net: ...)" }, "pass")).toBe("softfail");
  });
  it("falls back to Authentication-Results without a usable Received-SPF", () => {
    expect(spfVerdict({}, "pass")).toBe("pass");
    expect(spfVerdict({ "received-spf": "garbage" }, "fail")).toBe("fail");
    expect(spfVerdict(undefined, undefined)).toBeUndefined();
  });
});
