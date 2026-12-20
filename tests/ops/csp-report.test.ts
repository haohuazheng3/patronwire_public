import { beforeEach, describe, expect, it, vi } from "vitest";

const buffered: Array<{ source: string; message: string; route?: string | null; sample?: Record<string, unknown> | null }> = [];
vi.mock("@/lib/admin/errorBuffer", () => ({ bufferError: async (e: (typeof buffered)[number]) => void buffered.push(e) }));

import { blockedOrigin, cspMessage, isOurViolation, parseCspReports } from "@/lib/admin/cspReport";
import { POST } from "@/app/api/errors/csp/route";

const classic = (over: Record<string, unknown> = {}) => ({
  "csp-report": {
    "document-uri": "https://patronwire.com/dashboard/rules?x=1",
    "violated-directive": "script-src-elem",
    "effective-directive": "script-src-elem",
    "blocked-uri": "https://cdn.example.net/widget.js?token=abc",
    "source-file": "https://patronwire.com/_next/static/chunks/app.js",
    disposition: "enforce",
    ...over,
  },
});

describe("parseCspReports", () => {
  it("reads the classic report-uri body", () => {
    const [v] = parseCspReports(classic());
    expect(v.directive).toBe("script-src-elem");
    expect(v.blocked).toBe("https://cdn.example.net/widget.js?token=abc");
    expect(v.documentUrl).toBe("https://patronwire.com/dashboard/rules?x=1");
  });

  it("reads a Reporting API batch and skips other report types", () => {
    const vs = parseCspReports([
      { type: "csp-violation", body: { documentURL: "https://patronwire.com/", effectiveDirective: "connect-src", blockedURL: "https://api.example.org/v1", disposition: "enforce" } },
      { type: "deprecation", body: { id: "x" } },
    ]);
    expect(vs).toHaveLength(1);
    expect(vs[0].directive).toBe("connect-src");
  });

  it("returns nothing for malformed bodies", () => {
    for (const b of [null, 1, "x", {}, { "csp-report": "x" }, { "csp-report": { "blocked-uri": "https://a.b" } }, [{ type: "csp-violation" }]]) {
      expect(parseCspReports(b)).toEqual([]);
    }
  });
});

describe("filtering and grouping", () => {
  it("keeps only violations on our own pages from code we ship", () => {
    const [ours] = parseCspReports(classic());
    expect(isOurViolation(ours, "patronwire.com")).toBe(true);
    const [other] = parseCspReports(classic({ "document-uri": "https://evil.example/" }));
    expect(isOurViolation(other, "patronwire.com")).toBe(false);
    const [ext] = parseCspReports(classic({ "blocked-uri": "chrome-extension://abcdef/inject.js" }));
    expect(isOurViolation(ext, "patronwire.com")).toBe(false);
    const [extSrc] = parseCspReports(classic({ "blocked-uri": "inline", "source-file": "moz-extension://x/content.js" }));
    expect(isOurViolation(extSrc, "patronwire.com")).toBe(false);
    const [about] = parseCspReports(classic({ "blocked-uri": "about" }));
    expect(isOurViolation(about, "patronwire.com")).toBe(false);
  });

  it("groups by directive and blocked origin, never the full URL", () => {
    expect(blockedOrigin("https://cdn.example.net/widget.js?token=abc")).toBe("https://cdn.example.net");
    expect(blockedOrigin("inline")).toBe("inline");
    expect(blockedOrigin("data:")).toBe("data");
    const [v] = parseCspReports(classic());
    expect(cspMessage(v)).toBe("CSP blocked script-src-elem: https://cdn.example.net");
  });
});

describe("POST /api/errors/csp", () => {
  beforeEach(() => void buffered.splice(0));
  const post = (body: unknown, ip: string, headers: Record<string, string> = {}) =>
    POST(new Request("https://patronwire.com/api/errors/csp", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body), headers: { "content-type": "application/csp-report", "x-forwarded-for": ip, ...headers } }));

  it("buffers a violation on our page as a client error and always answers 204", async () => {
    const res = await post(classic(), "198.51.100.1");
    expect(res.status).toBe(204);
    expect(buffered).toHaveLength(1);
    expect(buffered[0]).toMatchObject({ source: "client", message: "CSP blocked script-src-elem: https://cdn.example.net", route: "/dashboard" });
    expect(buffered[0].sample).toMatchObject({ kind: "csp", url: "https://patronwire.com/dashboard/rules?x=1" });
  });

  it("drops noise, junk and oversized bodies without buffering", async () => {
    expect((await post(classic({ "document-uri": "https://evil.example/" }), "198.51.100.2")).status).toBe(204);
    expect((await post("not json", "198.51.100.3")).status).toBe(204);
    expect((await post(classic(), "198.51.100.4", { "content-length": "999999" })).status).toBe(204);
    expect(buffered).toHaveLength(0);
  });

  it("rate-limits one address", async () => {
    for (let i = 0; i < 15; i++) await post(classic(), "198.51.100.9");
    expect(buffered.length).toBe(10);
  });
});
