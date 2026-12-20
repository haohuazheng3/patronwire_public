import type { NextConfig } from "next";

/** The commit this build is (GitHub Actions' `vercel build`, or Vercel's own build on the fallback path); "" in dev. */
function siteBuild(): string {
  return process.env.VERCEL_GIT_COMMIT_SHA || process.env.GITHUB_SHA || process.env.SITE_BUILD_SHA || "";
}

/**
 * Content-Security-Policy. Pages are static (ISR), so there is no per-request nonce: inline scripts stay allowed and
 * the policy's job is to pin where code, frames and form posts may come from.
 *   - Clerk: its script and API live on clerk.<site> (the Frontend API host); avatars on img.clerk.com. Its abuse
 *     protection loads a script from cdn.protect.clerk.com that probes <id>.client.protect.clerk.com on several
 *     ports, and can show Cloudflare Turnstile (script + frame from challenges.cloudflare.com, a blob: worker).
 *   - FlowGlance: fw.js from flowglance.com, events to collect.flowglance.com.
 *   - Brand and show artwork are plain <img> from their own hosts, hence img-src https:.
 *   - Stripe Checkout and the Customer Portal are top-level navigations, not frames or form posts.
 * A policy change ships as Report-Only first (CSP_REPORT_ONLY = true), is checked in production for violations in the
 * sign-in, checkout and analytics flows, and is then enforced. Enforced since 2026-12-20, after a Report-Only run with
 * zero violations at desktop and 390 px on 10 public pages, the sign-in sheet through "Email me a code", the pricing
 * sign-in gate and the /dashboard redirect. Violations are reported to /api/errors/csp and reach the error inbox (a
 * new group emails the owner), which covers the signed-in screens the rehearsal could not reach.
 */
const CSP_REPORT_ONLY = false;
const CLERK_HOST = "https://clerk.patronwire.com";
const CSP = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline' ${CLERK_HOST} https://cdn.protect.clerk.com https://flowglance.com https://challenges.cloudflare.com`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  `connect-src 'self' ${CLERK_HOST} https://*.client.protect.clerk.com https://*.client.protect.clerk.com:* https://flowglance.com https://collect.flowglance.com https://clerk-telemetry.com`,
  "frame-src https://challenges.cloudflare.com",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "report-uri /api/errors/csp",
].join("; ");
const CSP_HEADER = CSP_REPORT_ONLY ? "Content-Security-Policy-Report-Only" : "Content-Security-Policy";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  env: { BUILD_AT: new Date().toISOString(), SITE_BUILD: siteBuild() },
  poweredByHeader: false,
  // `next dev` would otherwise write AGENTS.md at the repo root (only README.md may live there in the public mirror).
  agentRules: false,
  experimental: { agentUpgrade: false },
  // web-push calls url.parse(); loaded from node_modules so Node 24 does not log DEP0169 per cold start.
  serverExternalPackages: ["web-push"],
  // The sitemap index is regenerated at run time and decides from the posts on disk whether to list the blog's sitemap.
  outputFileTracingIncludes: { "/sitemap.xml": ["./src/content/blog/posts/**"] },
  // No remotePatterns: brand/creator images are plain <img> from their own hosts — never an open image proxy.
  images: { unoptimized: true },
  turbopack: {
    rules: { "*.css": { loaders: ["@tailwindcss/turbopack"], as: "*.css" } },
  },
  // IndexNow key file at the site root (/<INDEXNOW_KEY>.txt) served from the env at runtime, whichever way the site was
  // built. Same shape everywhere (.env.example, deploy.yml, scripts/indexnow.mjs): the IndexNow spec's 8-128 of
  // [A-Za-z0-9-] (32 hex recommended). An array is an afterFiles rewrite, so real files and routes (llms-full.txt,
  // public/<key>.txt written by deploy.yml) still win; the route answers only the configured key, anything else 404s.
  async rewrites() {
    return [{ source: "/:key([A-Za-z0-9-]{8,128}).txt", destination: "/api/indexnow-key/:key" }];
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
          { key: CSP_HEADER, value: CSP },
        ],
      },
      { source: "/sw.js", headers: [{ key: "Cache-Control", value: "no-cache, no-store, must-revalidate" }, { key: "Service-Worker-Allowed", value: "/" }] },
    ];
  },
};

export default nextConfig;
