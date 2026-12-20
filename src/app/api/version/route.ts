/**
 * Which build is live (components/site/VersionWatch.tsx asks). Vercel pins an open page's own requests to the
 * deployment it was loaded from (skew protection: Next.js sends the deployment id with them), so an app left open on
 * a phone keeps the old screens until it is reloaded. This plain fetch carries no id and is answered by the live
 * deployment: a different id means there is a newer version to load.
 *
 * Static: written once per build and served from the CDN, no function call (the proxy matcher skips this path too).
 * A new deployment replaces the file and purges the CDN; s-maxage=60 bounds any edge copy anyway.
 *
 * The id is the commit the build was made from (SITE_BUILD, next.config.ts), the same in a build made by GitHub
 * Actions and in one made by Vercel. A sibling product, until 2026-12-02, used VERCEL_DEPLOYMENT_ID, which a build made in
 * Actions does not have: the route answered {"id":""} and no open page ever learned of a new version.
 */
export const dynamic = "force-static";

export function GET() {
  return Response.json(
    { id: process.env.SITE_BUILD ?? "" },
    { headers: { "cache-control": "public, max-age=0, s-maxage=60, must-revalidate" } },
  );
}
