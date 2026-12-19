/** Domains, robots, redirects, text and classification helpers. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { classifyUrl, isInfraDomain, nameFromDomain, normaliseUrl, registrableDomain } from "@/lib/intel/domains";
import { isAllowed, parseRobots, policyFromResponse } from "@/lib/intel/robots";
import { jsRedirectTarget, metaRefreshTarget } from "@/lib/intel/resolve";
import { decodeEntities, slugify, snippet, stripTags, templateLines } from "@/lib/intel/text";
import { categoriesFromGenres, classifyText } from "@/lib/intel/classify";

describe("domains", () => {
  it("reduces hosts to the registrable domain", () => {
    expect(registrableDomain("https://www.notion.so/product?utm_source=x")).toBe("notion.so");
    expect(registrableDomain("shop.example.co.uk")).toBe("example.co.uk");
  });

  it("classifies sponsor links", () => {
    expect(classifyUrl("https://workos.com/?utm_source=lenny")).toEqual({ type: "brand", domain: "workos.com" });
    // Impact links are never fetched (link fingerprint only): the brand comes from the subdomain hint.
    expect(classifyUrl("https://shopify.pxf.io/c/123/456/789")).toMatchObject({ type: "affiliate", network: "impact", nameHint: "shopify", resolve: false });
    expect(classifyUrl("https://bit.ly/3abc")).toEqual({ type: "shortener" });
    expect(classifyUrl("https://deel.go.link/x")).toEqual({ type: "shortener" });
    expect(classifyUrl("https://www.lennysnewsletter.com/p/foo", ["lennysnewsletter.com"])).toEqual({ type: "own" });
    expect(classifyUrl("https://example.substack.com/p/x")).toMatchObject({ type: "infra" });
    expect(classifyUrl("https://www.instagram.com/foo")).toMatchObject({ type: "infra" });
    expect(classifyUrl("https://podtrac.com/pts/redirect.mp3/x")).toMatchObject({ type: "infra" });
  });

  it("normalises URLs and names", () => {
    expect(normaliseUrl("HTTPS://WWW.Example.com/a/?utm_source=x#frag")).toBe("https://www.example.com/a/?utm_source=x");
    expect(isInfraDomain("cloudfront.net")).toBe(true);
    expect(isInfraDomain("workos.com")).toBe(false);
    expect(nameFromDomain("athleticgreens.com")).toBe("Athleticgreens");
  });
});

describe("robots.txt", () => {
  it("applies Apple's rules: root /lookup allowed, localised lookup and search disallowed", () => {
    const p = parseRobots(readFileSync("tests/intel/fixtures/itunes-robots.txt", "utf8"), "patronwirebot");
    expect(isAllowed(p, "/lookup?id=1")).toBe(true);
    expect(isAllowed(p, "/us/lookup?id=1")).toBe(false);
    expect(isAllowed(p, "/search?term=x")).toBe(false);
    expect(isAllowed(p, "/WebObjects/x")).toBe(false);
  });

  it("prefers the bot's own group and keeps crawl-delay / sitemaps", () => {
    const p = parseRobots("User-agent: *\nDisallow: /private\n\nUser-agent: PatronWireBot\nDisallow: /nobot\nCrawl-delay: 5\nSitemap: https://x.com/s.xml", "patronwirebot");
    expect(isAllowed(p, "/private")).toBe(true);
    expect(isAllowed(p, "/nobot/x")).toBe(false);
    expect(p.crawlDelay).toBe(5);
    expect(p.sitemaps).toEqual(["https://x.com/s.xml"]);
  });

  it("missing robots.txt allows, server errors disallow", () => {
    expect(policyFromResponse(404, "", "patronwirebot").disallowAll).toBe(false);
    expect(policyFromResponse(503, "", "patronwirebot").disallowAll).toBe(true);
  });
});

describe("redirect targets in HTML", () => {
  it("reads meta refresh and simple JS redirects", () => {
    expect(metaRefreshTarget('<meta http-equiv="refresh" content="0; url=https://workos.com/?ref=x">', "https://bit.ly/x")).toBe("https://workos.com/?ref=x");
    expect(jsRedirectTarget('<script>window.location.href = "https://notion.so/x"</script>', "https://a.b/")).toBe("https://notion.so/x");
    expect(jsRedirectTarget('<script>location.replace("/next")</script>', "https://a.b/c")).toBe("https://a.b/next");
    expect(metaRefreshTarget("<p>no redirect</p>", "https://a.b/")).toBeNull();
  });
});

describe("text", () => {
  it("snippets stay within 280 characters around the focus", () => {
    const s = snippet("x ".repeat(200) + "WorkOS sponsor here " + "y ".repeat(200), "WorkOS");
    expect(s.length).toBeLessThanOrEqual(280);
    expect(s).toContain("WorkOS sponsor here");
    expect(snippet("a ".repeat(400)).length).toBeLessThanOrEqual(280);
  });

  it("slugs, entities, tags", () => {
    expect(slugify("Lenny's Podcast: Product | Growth")).toBe("lennys-podcast-product-growth");
    expect(decodeEntities("&amp;&#39;&#x27;&rsquo;")).toBe("&''’");
    expect(stripTags("<b>Hi</b> <i>there</i>")).toBe("Hi there");
  });

  it("finds per-feed boilerplate lines", () => {
    const items = Array.from({ length: 6 }, (_, i) => [`Episode ${i} is about something new`, "Follow us on Instagram for more", "Music by Example Band"]);
    const t = templateLines(items, 5);
    expect(t.has("follow us on instagram for more")).toBe(true);
    expect([...t].some((l) => l.startsWith("episode"))).toBe(true); // digits normalised: same template line
  });
});

describe("classification", () => {
  it("is conservative: weak hits return nothing", () => {
    expect(classifyText("hello world")).toEqual([]);
    expect(classifyText("AI agents for developers API SDK")).toEqual(["developer-tools", "ai-tools"]);
    expect(categoriesFromGenres(["Technology"]).length).toBeGreaterThan(0);
  });
});
