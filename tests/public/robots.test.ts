import { describe, expect, it } from "vitest";
import { siteRobots } from "@/lib/seo/meta";
import { AI_AGENTS, PRIVATE_PATHS, SEARCH_AGENTS, robotsRules } from "@/lib/seo/robots";

describe("robotsRules", () => {
  it("closes the whole site until indexing is switched on", () => {
    expect(robotsRules(false, "https://patronwire.com")).toEqual({ rules: [{ userAgent: "*", disallow: "/" }] });
  });

  it("opens the site with explicit answer-engine groups", () => {
    const r = robotsRules(true, "https://patronwire.com");
    const rules = Array.isArray(r.rules) ? r.rules : [r.rules];
    expect(r.sitemap).toBe("https://patronwire.com/sitemap.xml");
    expect(rules).toHaveLength(AI_AGENTS.length + SEARCH_AGENTS.length + 1);
    for (const rule of rules) expect(rule.disallow).toEqual(PRIVATE_PATHS);
    const agents = rules.map((x) => x.userAgent);
    for (const ua of ["GPTBot", "OAI-SearchBot", "ClaudeBot", "Claude-SearchBot", "PerplexityBot", "Google-Extended", "Applebot-Extended", "CCBot"]) expect(agents).toContain(ua);
    expect(PRIVATE_PATHS).toEqual(expect.arrayContaining(["/dashboard", "/api/", "/admin", "/checkout"]));
  });

  it("names Googlebot and Bingbot with the same rules as everyone else", () => {
    const r = robotsRules(true, "https://patronwire.com");
    const rules = Array.isArray(r.rules) ? r.rules : [r.rules];
    const wildcard = rules.find((x) => x.userAgent === "*");
    for (const ua of ["Googlebot", "Bingbot"]) {
      const group = rules.find((x) => x.userAgent === ua);
      expect(group).toEqual({ userAgent: ua, allow: "/", disallow: wildcard?.disallow });
    }
  });

  it("never opts out of AI use: no group blocks an answer engine", () => {
    const r = robotsRules(true, "https://patronwire.com");
    const rules = Array.isArray(r.rules) ? r.rules : [r.rules];
    for (const rule of rules) expect(rule.allow).toBe("/");
  });
});

describe("the site-wide robots meta", () => {
  it("lets search results show the whole snippet and large previews once the site is open", () => {
    expect(siteRobots(true)).toEqual({ index: true, follow: true, "max-snippet": -1, "max-image-preview": "large", "max-video-preview": -1 });
  });

  it("stays closed, with nothing else, until then", () => {
    expect(siteRobots(false)).toEqual({ index: false, follow: false });
  });

  it("never asks AI crawlers to stay away", () => {
    for (const rules of [siteRobots(true), siteRobots(false)]) expect(JSON.stringify(rules)).not.toMatch(/noai|noimageai/i);
  });
});
