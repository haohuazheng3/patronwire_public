/**
 * robots.txt rules (pure; tested). Closed site → Disallow / for everyone. Open site → everything public is
 * allowed, with explicit groups for search and answer engines (a crawler obeys only its most specific group, so
 * each group repeats the private paths).
 */
import type { MetadataRoute } from "next";

export const AI_AGENTS = [
  "GPTBot",
  "OAI-SearchBot",
  "ChatGPT-User",
  "ClaudeBot",
  "Claude-User",
  "Claude-SearchBot",
  "anthropic-ai",
  "PerplexityBot",
  "Perplexity-User",
  "Google-Extended",
  "Applebot",
  "Applebot-Extended",
  "CCBot",
  "Meta-ExternalAgent",
  "Meta-ExternalFetcher",
  "Amazonbot",
  "DuckAssistBot",
  "cohere-ai",
  "MistralAI-User",
  "YouBot",
  "Bytespider",
] as const;

/** The two search crawlers, named so their access never depends on how a parser reads the wildcard group. */
export const SEARCH_AGENTS = ["Googlebot", "Bingbot"] as const;

export const PRIVATE_PATHS = ["/dashboard", "/api/", "/admin", "/checkout"];

export function robotsRules(indexable: boolean, siteUrl: string): MetadataRoute.Robots {
  if (!indexable) return { rules: [{ userAgent: "*", disallow: "/" }] };
  return {
    rules: [
      { userAgent: "*", allow: "/", disallow: PRIVATE_PATHS },
      ...[...SEARCH_AGENTS, ...AI_AGENTS].map((ua) => ({ userAgent: ua, allow: "/", disallow: PRIVATE_PATHS })),
    ],
    sitemap: `${siteUrl}/sitemap.xml`,
    host: siteUrl,
  };
}
