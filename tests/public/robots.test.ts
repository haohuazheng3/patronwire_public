import { describe, expect, it } from "vitest";
import { AI_AGENTS, PRIVATE_PATHS, robotsRules } from "@/lib/seo/robots";

describe("robotsRules", () => {
  it("closes the whole site until indexing is switched on", () => {
    expect(robotsRules(false, "https://patronwire.com")).toEqual({ rules: [{ userAgent: "*", disallow: "/" }] });
  });

  it("opens the site with explicit answer-engine groups", () => {
    const r = robotsRules(true, "https://patronwire.com");
    const rules = Array.isArray(r.rules) ? r.rules : [r.rules];
    expect(r.sitemap).toBe("https://patronwire.com/sitemap.xml");
    expect(rules).toHaveLength(AI_AGENTS.length + 1);
    for (const rule of rules) expect(rule.disallow).toEqual(PRIVATE_PATHS);
    const agents = rules.map((x) => x.userAgent);
    for (const ua of ["GPTBot", "OAI-SearchBot", "ClaudeBot", "Claude-SearchBot", "PerplexityBot", "Google-Extended", "Applebot-Extended", "CCBot"]) expect(agents).toContain(ua);
    expect(PRIVATE_PATHS).toEqual(expect.arrayContaining(["/dashboard", "/api/", "/admin", "/checkout"]));
  });
});
