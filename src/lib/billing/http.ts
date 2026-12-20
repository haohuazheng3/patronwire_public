/** JSON responses for the billing routes, in the shapes the dashboard and pricing page rely on. Always private, never cached. */
export const PRIVATE_HEADERS = { "cache-control": "private, no-store" } as const;

export function json(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: PRIVATE_HEADERS });
}

export function badRequest(detail: string, message?: string): Response {
  return json({ error: "bad_request", detail, ...(message ? { message } : {}) }, 400);
}

/** Read a JSON body without throwing (a malformed body is a 400, not a 500). */
export async function readJson(req: Request): Promise<unknown> {
  try {
    return await req.json();
  } catch {
    return null;
  }
}

/**
 * Same-origin guard for state-changing POSTs. Clerk's session cookie is SameSite=Lax (no cross-site POSTs carry
 * it), and JSON bodies need a CORS preflight; this refuses a foreign Origin outright as a second line.
 */
export function sameOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return true; // same-origin fetches from older browsers, server-to-server tools
  try {
    return new URL(origin).host === new URL(req.url).host || new URL(origin).host === req.headers.get("x-forwarded-host");
  } catch {
    return false;
  }
}

export function forbidden(): Response {
  return json({ error: "forbidden" }, 403);
}

/**
 * A relative path on this site (no scheme, no protocol-relative //, no backslash tricks), else null. The URL parser
 * folds dot segments ("/.//host" becomes "//host"), so the path is judged in its normalised form and returned in it.
 */
export function safePath(p: unknown): string | null {
  if (typeof p !== "string" || p.length > 512) return null;
  if (!p.startsWith("/") || p.startsWith("//") || /[\u0000-\u001f\u007f\\]/.test(p)) return null;
  const base = "https://patronwire.invalid";
  let u: URL;
  try {
    u = new URL(p, base);
  } catch {
    return null;
  }
  if (u.origin !== base || u.pathname.startsWith("//") || u.pathname.includes("\\")) return null;
  return `${u.pathname}${u.search}${u.hash}`;
}

/** Body of checkout / change: a paid plan and an interval. */
export function parsePlanPick(body: unknown): { plan: "scout" | "pro" | "studio"; interval: "month" | "year" } | null {
  const b = body as { plan?: unknown; interval?: unknown } | null;
  const plan = b?.plan;
  const interval = b?.interval;
  if (plan !== "scout" && plan !== "pro" && plan !== "studio") return null;
  if (interval !== "month" && interval !== "year") return null;
  return { plan, interval };
}
