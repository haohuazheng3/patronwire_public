import { describe, expect, it } from "vitest";
import { sameOriginFetch } from "@/lib/public/api";

const url = "https://patronwire.com/api/brand/acme/history?offset=0";
const req = (h: Record<string, string>) => new Request(url, { headers: h });

describe("sameOriginFetch (metered GETs only answer the site's own fetch)", () => {
  it("trusts Sec-Fetch-Site when the browser sends it", () => {
    expect(sameOriginFetch(req({ "sec-fetch-site": "same-origin" }))).toBe(true);
    expect(sameOriginFetch(req({ "sec-fetch-site": "cross-site" }))).toBe(false);
    expect(sameOriginFetch(req({ "sec-fetch-site": "same-site" }))).toBe(false);
    // Typed into the address bar or opened from a bookmark: not the page's fetch either.
    expect(sameOriginFetch(req({ "sec-fetch-site": "none" }))).toBe(false);
    // A forged Referer can't override what the browser said.
    expect(sameOriginFetch(req({ "sec-fetch-site": "cross-site", referer: "https://patronwire.com/brands/acme" }))).toBe(false);
  });

  it("falls back to Origin, then Referer, for browsers without Fetch Metadata", () => {
    expect(sameOriginFetch(req({ origin: "https://patronwire.com" }))).toBe(true);
    expect(sameOriginFetch(req({ origin: "https://evil.example" }))).toBe(false);
    expect(sameOriginFetch(req({ referer: "https://patronwire.com/brands/acme" }))).toBe(true);
    expect(sameOriginFetch(req({ referer: "https://patronwire.com.evil.example/x" }))).toBe(false);
  });

  it("refuses when nothing says where the request came from", () => {
    expect(sameOriginFetch(req({}))).toBe(false);
    expect(sameOriginFetch(req({ origin: "null" }))).toBe(false);
  });
});
