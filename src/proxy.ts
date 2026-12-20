import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";
import { NextResponse, type NextFetchEvent, type NextRequest } from "next/server";
import { adminTokenFrom, verifyAdminToken } from "@/lib/admin/session";

const isProtected = createRouteMatcher(["/dashboard", "/dashboard/(.*)", "/checkout/success", "/checkout/success/(.*)"]);
const isAdmin = createRouteMatcher(["/admin", "/admin/(.*)", "/api/admin/(.*)"]);
const isAdminPublic = createRouteMatcher(["/admin/login", "/api/admin/login", "/api/admin/logout"]);

/** Internal documents never served, whatever ends up in public/ by mistake. */
const INTERNAL_DOC = /^\/(?:seo|account|claude|gsc|agents|nofollow)\.md$|^\/ops-reports(?:\/|$)|^\/docs\/.*\.md$/i;

/**
 * Clerk session handling for every non-static route. Members-only pages send visitors to the sign-in sheet
 * (?signin=1&next=…). Admin routes need the password session cookie or a Clerk email in ADMIN_EMAILS.
 */
const withClerk = clerkMiddleware(async (auth, req) => {
  const path = req.nextUrl.pathname;
  if (INTERNAL_DOC.test(path)) return new NextResponse("Not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
  if (isAdmin(req) && !isAdminPublic(req)) {
    const ok = await verifyAdminToken(adminTokenFrom(req), process.env.ADMIN_SESSION_SECRET ?? "");
    if (!ok) {
      // The default Clerk session token carries no email claim, so the proxy only asks for a signed-in session here.
      // That alone lets any member through, so it is never the lock that keeps data in: every (panel) page calls
      // requireAdmin itself (not just the layout — an RSC request can make Next skip a layout), and every query and
      // action in lib/admin calls assertAdmin before touching the database (lib/admin/guard.ts), checking the
      // account email against ADMIN_EMAILS via the Clerk Backend API. Anyone else gets a redirect or a 401.
      const { userId } = await auth();
      if (!userId) {
        if (path.startsWith("/api/")) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
        return NextResponse.redirect(new URL(`/admin/login?next=${encodeURIComponent(path)}`, req.url));
      }
    }
    return;
  }
  if (isProtected(req)) {
    const back = path.startsWith("/checkout/success") ? `${path}${req.nextUrl.search}` : path;
    await auth.protect({ unauthenticatedUrl: new URL(`/?signin=1&next=${encodeURIComponent(back)}`, req.url).toString() });
  }
});

/*
 * FlowGlance AEO beacon — keep it when editing this file.
 * AI crawlers never run JavaScript, so fw.js cannot see them. When one requests a page, the hit is posted to
 * FlowGlance after the response is on its way; a failed post is dropped. People never trigger this.
 */
const FW_SITE_KEY = process.env.NEXT_PUBLIC_FLOWGLANCE_KEY?.trim();
const FW_AI_CRAWLER = /ChatGPT-User|OAI-SearchBot|OAI-AdsBot|GPTBot|Claude-User|Claude-SearchBot|ClaudeBot|anthropic-ai|Perplexity-User|PerplexityBot|MistralAI-User|meta-externalfetcher|meta-externalagent|Meta-ExternalFetcher|Meta-ExternalAgent|FacebookBot|Google-NotebookLM|Google-CloudVertexBot|DuckAssistBot|Applebot\/|YouBot|Amazonbot|CCBot|Bytespider|cohere-ai|cohere-training-data-crawler|AI2Bot|Diffbot|PanguBot|Timpibot|omgili/i;
const FW_BEACON_HEADERS = ["host", "signature-agent", "signature-input", "signature", "sec-fetch-dest", "sec-purpose", "next-router-prefetch", "rsc"];
const FW_NOT_A_PAGE = /^\/(?:api|_next|_vercel)(?:\/|$)|\.(?:js|mjs|css|map|png|jpe?g|gif|svg|ico|webp|avif|woff2?|ttf|otf|mp4|webm)$/i;

function reportAiCrawler(req: NextRequest, event: NextFetchEvent): boolean {
  const ua = req.headers.get("user-agent") ?? "";
  if (!FW_AI_CRAWLER.test(ua) && !req.headers.has("signature-agent")) return false;
  const path = req.nextUrl.pathname;
  if (!FW_SITE_KEY || FW_NOT_A_PAGE.test(path)) return true;
  try {
    const h: Record<string, string> = {};
    for (const name of FW_BEACON_HEADERS) {
      const value = req.headers.get(name);
      if (value) h[name] = value;
    }
    event.waitUntil(
      fetch("https://flowglance.com/api/crawl", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          k: FW_SITE_KEY,
          p: path,
          ua,
          ip: req.headers.get("cf-connecting-ip") ?? req.headers.get("true-client-ip") ?? req.headers.get("x-real-ip") ?? req.headers.get("x-forwarded-for")?.split(",")[0]?.trim(),
          h,
        }),
      }).catch(() => {}),
    );
  } catch {
    /* never block the page */
  }
  return true;
}

/**
 * Routes that read the Clerk session on the server (auth()/currentUser()). Public pages never do — the sign-in sheet,
 * gates and follow buttons are client components — so they skip the middleware entirely (one fewer function
 * invocation per page view). /api/health and the CDN-cached endpoints stay out too.
 */
const NEEDS_CLERK = /^\/(?:dashboard|checkout|admin)(?:\/|$)|^\/api\/(?!version(?:\/|$)|websub\/|health(?:\/|$)|ratelimit-test(?:\/|$))/;

export default function proxy(req: NextRequest, event: NextFetchEvent) {
  const path = req.nextUrl.pathname;
  reportAiCrawler(req, event);
  if (INTERNAL_DOC.test(path)) return new NextResponse("Not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
  if (!NEEDS_CLERK.test(path)) return NextResponse.next();
  return withClerk(req, event);
}

// Literal matcher (Next reads it statically): member, checkout and admin pages, the API (minus the CDN-cached and
// probe endpoints), the internal-doc guard, and AI crawlers anywhere (for the FlowGlance beacon only).
export const config = {
  matcher: [
    "/dashboard",
    "/dashboard/:path*",
    "/checkout/:path*",
    "/admin",
    "/admin/:path*",
    "/(api(?!/(?:version|websub/|health|ratelimit-test)))(.*)",
    "/:doc(seo|account|claude|gsc|agents|nofollow).md",
    { source: "/((?!_next/|_vercel/|api/|.*\\.(?:js|mjs|css|map|png|jpe?g|gif|svg|ico|webp|avif|woff2?|ttf|otf|mp4|webm)$).*)", has: [{ type: "header", key: "user-agent", value: ".*(ChatGPT-User|OAI-SearchBot|OAI-AdsBot|GPTBot|Claude-User|Claude-SearchBot|ClaudeBot|anthropic-ai|Perplexity-User|PerplexityBot|MistralAI-User|meta-externalfetcher|meta-externalagent|Meta-ExternalFetcher|Meta-ExternalAgent|FacebookBot|Google-NotebookLM|Google-CloudVertexBot|DuckAssistBot|Applebot/|YouBot|Amazonbot|CCBot|Bytespider|cohere-ai|cohere-training-data-crawler|AI2Bot|Diffbot|PanguBot|Timpibot|omgili).*" }] },
    { source: "/((?!_next/|_vercel/|api/|.*\\.(?:js|mjs|css|map|png|jpe?g|gif|svg|ico|webp|avif|woff2?|ttf|otf|mp4|webm)$).*)", has: [{ type: "header", key: "signature-agent" }] },
  ],
};
