/**
 * Request/response helpers for /api/admin/* and the public form endpoints (/api/contact, /api/remove). They accept
 * JSON (client components) and classic form posts (no-JS fallback): a form post gets a 303 back to where it came from,
 * JSON gets JSON.
 */
import type { z } from "zod";

export const NO_STORE = { "cache-control": "private, no-store" } as const;

export interface Input {
  data: Record<string, unknown>;
  form: boolean;
  /** Where a form post returns to (a same-site path), from the `back` field or the Referer. */
  back: string | null;
}

/** Reads up to `maxBytes` of the body as JSON or form fields; null when unreadable or too large. */
export async function readInput(req: Request, maxBytes = 64_000): Promise<Input | null> {
  const len = Number(req.headers.get("content-length") ?? 0);
  if (len > maxBytes) return null;
  const type = (req.headers.get("content-type") ?? "").toLowerCase();
  let text: string;
  try {
    text = await req.text();
  } catch {
    return null;
  }
  if (text.length > maxBytes) return null;
  const referer = req.headers.get("referer");
  if (type.includes("application/x-www-form-urlencoded") || type.includes("multipart/form-data")) {
    let fd: FormData;
    try {
      fd = await new Response(text, { headers: { "content-type": req.headers.get("content-type") ?? "" } }).formData();
    } catch {
      return null;
    }
    const data: Record<string, unknown> = {};
    for (const [k, v] of fd.entries()) {
      if (typeof v !== "string") continue;
      const prev = data[k];
      data[k] = prev === undefined ? v : Array.isArray(prev) ? [...prev, v] : [prev, v];
    }
    const back = typeof data.back === "string" ? data.back : referer;
    return { data, form: true, back: safeBack(back, req.url) };
  }
  try {
    const parsed = text ? (JSON.parse(text) as unknown) : {};
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return { data: parsed as Record<string, unknown>, form: false, back: null };
  } catch {
    return null;
  }
}

/** Only a path on this site (never an open redirect). */
export function safeBack(back: string | null | undefined, reqUrl: string): string | null {
  if (!back) return null;
  try {
    const base = new URL(reqUrl);
    const u = new URL(back, base);
    if (u.origin !== base.origin) return null;
    if (!u.pathname.startsWith("/") || u.pathname.startsWith("//")) return null;
    return `${u.pathname}${u.search}`;
  } catch {
    return null;
  }
}

export function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: NO_STORE });
}

export function badRequest(detail: unknown): Response {
  return json({ error: "bad_request", detail }, 400);
}

/** Zod issues as short "path: message" strings. */
export function issues(e: z.ZodError): string[] {
  return e.issues.slice(0, 8).map((i) => `${i.path.join(".") || "body"}: ${i.message}`);
}

/**
 * The answer to a mutation: JSON for fetch callers; for a form post a 303 back to the page (with ?ok=… or ?error=…
 * appended so the page can say what happened).
 */
export function reply(req: Request, input: Input | null, body: Record<string, unknown>, status = 200, fallbackBack = "/"): Response {
  if (!input?.form) return json(body, status);
  const target = new URL(input.back ?? fallbackBack, req.url);
  if (status >= 400) target.searchParams.set("error", String(body.error ?? "failed"));
  else target.searchParams.set("ok", "1");
  return new Response(null, { status: 303, headers: { location: `${target.pathname}${target.search}`, ...NO_STORE } });
}
