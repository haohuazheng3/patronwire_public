/**
 * Fetcher egress policy (no network: global fetch is stubbed, DNS is injected). Every hop is re-checked against the
 * never-fetch list, the URL-shape rules and the resolved addresses; Retry-After pauses the whole host.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHostRegistry, egressShapeProblem, Fetcher, isPrivateAddress, type Lookup } from "@/lib/intel/fetcher";
import { neverFetchReason } from "@/lib/intel/domains";

type Reply = { status: number; headers?: Record<string, string>; body?: string };

/** Stub fetch: robots.txt is always 404 (allow all); other URLs answer from `routes`. Records every URL asked. */
function stubFetch(routes: Record<string, Reply>): string[] {
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (input: string | URL) => {
    const url = String(input);
    asked.push(url);
    if (url.endsWith("/robots.txt")) return new Response("", { status: 404 });
    const r = routes[url];
    if (!r) return new Response("not found", { status: 404 });
    return new Response(r.status >= 300 && r.status < 400 ? null : r.body ?? "ok", { status: r.status, headers: r.headers });
  });
  return asked;
}

const publicDns: Lookup = async (h) => (h === "internal.example.net" ? ["10.0.0.5"] : ["93.184.216.34"]);
const mk = (deadlineMs = 30_000) => new Fetcher({ deadline: Date.now() + deadlineMs, minSpacingMs: 0, ua: "test-bot", hosts: createHostRegistry(), lookup: publicDns });

afterEach(() => vi.unstubAllGlobals());

describe("egress guard", () => {
  it("classifies private, loopback, link-local, CGNAT and mapped addresses", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fc00::1", "fe80::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "not-an-ip"])
      expect(isPrivateAddress(ip), ip).toBe(true);
    for (const ip of ["93.184.216.34", "8.8.8.8", "2606:4700:4700::1111"]) expect(isPrivateAddress(ip), ip).toBe(false);
  });

  it("refuses odd URL shapes before any lookup", () => {
    expect(egressShapeProblem(new URL("http://169.254.169.254/latest/meta-data"))).not.toBeNull();
    expect(egressShapeProblem(new URL("https://example.com:8443/"))).not.toBeNull();
    expect(egressShapeProblem(new URL("https://user:pw@example.com/"))).not.toBeNull();
    expect(egressShapeProblem(new URL("http://localhost/"))).not.toBeNull();
    expect(egressShapeProblem(new URL("http://intranet/"))).not.toBeNull();
    expect(egressShapeProblem(new URL("https://example.com/feed.xml"))).toBeNull();
  });

  it("never-fetch hosts: networks, LinkedIn, YouTube, Substack pages (feeds allowed)", () => {
    expect(neverFetchReason("https://shopify.pxf.io/c/1/2/3")).toBe("impact");
    expect(neverFetchReason("https://acme.partnerlinks.io/x")).toBe("partnerstack");
    expect(neverFetchReason("https://lnkd.in/abc")).toBe("linkedin");
    expect(neverFetchReason("https://youtu.be/dQw4w9WgXcQ")).toBe("youtube");
    expect(neverFetchReason("https://example.substack.com/p/post")).toBe("substack-page");
    expect(neverFetchReason("https://example.substack.com/feed")).toBeNull();
    expect(neverFetchReason("https://example.com/")).toBeNull();
  });
});

describe("Fetcher", () => {
  it("re-checks every redirect hop: a hop to a never-fetch host is refused without a request", async () => {
    const asked = stubFetch({ "https://news.example.com/a": { status: 301, headers: { location: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" } } });
    const r = await mk().fetch("https://news.example.com/a");
    expect(r.ok).toBe(false);
    expect(r.blocked).toMatch(/never-fetch/);
    expect(asked.some((u) => u.includes("youtube.com"))).toBe(false);
  });

  it("refuses a redirect to a host that resolves to a private address", async () => {
    const asked = stubFetch({ "https://a.example.com/": { status: 302, headers: { location: "http://internal.example.net/admin" } } });
    const r = await mk().fetch("https://a.example.com/");
    expect(r.blocked).toBe("refused: private address");
    expect(asked.some((u) => u.includes("internal.example.net"))).toBe(false);
  });

  it("refuses IP literals and non-web ports with zero requests", async () => {
    const asked = stubFetch({});
    const f = mk();
    expect((await f.fetch("http://169.254.169.254/latest/meta-data")).blocked).toBeTruthy();
    expect((await f.fetch("https://example.com:8443/")).blocked).toBeTruthy();
    expect(asked).toEqual([]);
  });

  it("follows allowed redirects itself and reports the last hop", async () => {
    stubFetch({
      "https://example.com/old": { status: 301, headers: { location: "/new" } },
      "https://example.com/new": { status: 200, body: "<rss/>" },
    });
    const r = await mk().fetch("https://example.com/old");
    expect(r.ok).toBe(true);
    expect(r.finalUrl).toBe("https://example.com/new");
    expect(r.text).toBe("<rss/>");
  });

  it("Retry-After pauses the host: past the deadline the request and later ones to that host are deferred", async () => {
    const asked = stubFetch({ "https://slow.example.com/x": { status: 429, headers: { "retry-after": "120" } } });
    const hosts = createHostRegistry();
    const f = new Fetcher({ deadline: Date.now() + 10_000, minSpacingMs: 0, ua: "test-bot", hosts, lookup: publicDns });
    const r1 = await f.fetch("https://slow.example.com/x");
    expect(r1.error).toBe("deadline");
    const before = asked.length;
    const r2 = await f.fetch("https://slow.example.com/y");
    expect(r2.error).toBe("deadline");
    expect(asked.length).toBe(before); // nothing more was sent to the paused host
    expect((hosts.get("slow.example.com")?.nextAt ?? 0) - Date.now()).toBeGreaterThan(100_000);
  });

  it("a name that does not resolve is a non-retryable lookup failure", async () => {
    stubFetch({});
    const f = new Fetcher({ deadline: Date.now() + 10_000, minSpacingMs: 0, ua: "test-bot", hosts: createHostRegistry(), lookup: async () => [] });
    const r = await f.fetch("https://gone.example.com/");
    expect(r.status).toBe(0);
    expect(r.error).toMatch(/ENOTFOUND/);
  });
});
