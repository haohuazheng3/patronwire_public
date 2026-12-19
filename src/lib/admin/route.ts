/**
 * One shape for every /api/admin/* mutation: admin check → same-origin check → zod → action → ops_log (inside the
 * action) → JSON (or a 303 back for a no-JS form post). Unexpected failures land in the error inbox.
 */
import type { z } from "zod";
import { errorMessage, recordError } from "@/lib/errors";
import { AdminError } from "./actions";
import { AdminAuthError, adminApiGuard, type AdminWho } from "./guard";
import { issues, readInput, reply } from "./http";
import { sameOrigin } from "./clientErrors";

export function adminMutation<S extends z.ZodType>(
  schema: S,
  run: (input: z.infer<S>, who: AdminWho) => Promise<Record<string, unknown>>,
  back: string,
): (req: Request) => Promise<Response> {
  return async function POST(req: Request): Promise<Response> {
    const g = await adminApiGuard();
    if (g.denied) return g.denied;
    // The session cookies are SameSite=Lax (no cross-site POSTs carry them); this is the second lock.
    const origin = req.headers.get("origin");
    if (origin && !sameOrigin(origin, null, req.headers.get("x-forwarded-host") ?? req.headers.get("host"))) {
      return Response.json({ error: "forbidden" }, { status: 403, headers: { "cache-control": "private, no-store" } });
    }
    const input = await readInput(req);
    if (!input) return reply(req, null, { error: "bad_request", detail: "unreadable body" }, 400, back);
    const parsed = schema.safeParse(input.data);
    if (!parsed.success) return reply(req, input, { error: "bad_request", detail: issues(parsed.error) }, 400, back);
    try {
      const result = await run(parsed.data, g.who);
      return reply(req, input, { ok: true, ...result }, 200, back);
    } catch (e) {
      if (e instanceof AdminError) return reply(req, input, { error: e.code, detail: e.message }, e.status, back);
      if (e instanceof AdminAuthError) return reply(req, input, { error: "unauthorized" }, 401, back);
      const msg = errorMessage(e);
      await recordError("server", `admin action failed: ${msg}`, { path: new URL(req.url).pathname }, { route: new URL(req.url).pathname });
      return reply(req, input, { error: "failed", detail: msg.slice(0, 300) }, 500, back);
    }
  };
}
