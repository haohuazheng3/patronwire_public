import type { NextConfig } from "next";

/** The commit this build is (Vercel's own build, GitHub Actions' `vercel build`, or scripts/ops/deploy-local.sh); "" in dev. */
function siteBuild(): string {
  return process.env.VERCEL_GIT_COMMIT_SHA || process.env.GITHUB_SHA || process.env.SITE_BUILD_SHA || "";
}

const nextConfig: NextConfig = {
  reactStrictMode: true,
  env: { BUILD_AT: new Date().toISOString(), SITE_BUILD: siteBuild() },
  poweredByHeader: false,
  // `next dev` would otherwise write AGENTS.md at the repo root (only README.md may live there in the public mirror).
  agentRules: false,
  experimental: { agentUpgrade: false },
  // web-push calls url.parse(); loaded from node_modules so Node 24 does not log DEP0169 per cold start.
  serverExternalPackages: ["web-push"],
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
        ],
      },
      { source: "/sw.js", headers: [{ key: "Cache-Control", value: "no-cache, no-store, must-revalidate" }, { key: "Service-Worker-Allowed", value: "/" }] },
    ];
  },
};

export default nextConfig;
