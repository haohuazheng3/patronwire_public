import { z } from "zod";
import { db, hasDatabase, schema } from "@/lib/db";
import { rateLimitStrict, clientIp } from "@/lib/rate-limit";
import { errorMessage, recordError } from "@/lib/errors";
import { issues, readInput, reply } from "@/lib/admin/http";
import { notifyOwnerWithReply } from "@/lib/admin/notify";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** http(s) URLs only (z.url() alone accepts javascript: and friends). */
const httpUrl = z
  .string()
  .trim()
  .max(1000)
  .transform((v) => (/^[a-z][a-z0-9+.-]*:/i.test(v) ? v : `https://${v}`))
  .pipe(z.url().refine((v) => /^https?:\/\//i.test(v), "must be an http(s) URL"));

const Body = z.object({
  url: httpUrl,
  email: z.email().max(200),
  relation: z.preprocess((v) => (v === "" ? undefined : v), z.enum(["creator", "brand", "other"]).optional()),
  reason: z.string().trim().max(3000).optional(),
  /** Honeypot. */
  website: z.string().max(500).optional(),
});

/**
 * POST /api/remove {url, email, relation?, reason?, website?} → {ok:true}. A creator or brand asks us to remove a page
 * or stop tracking an outlet; stored in opt_outs and handled from /admin/messages within 7 days (internal notes rule 6).
 * The owner is emailed with Reply-To set to the requester. 5 requests per IP per hour.
 * One of the few anonymous routes that write Neon (the request has to be stored). The limiter's in-memory gate
 * (lib/rate-limit.ts) refuses an address this instance has already seen 5 times before any database write.
 */
export async function POST(req: Request) {
  const input = await readInput(req, 32_000);
  if (!input) return reply(req, null, { error: "bad_request", detail: "unreadable body" }, 400, "/remove");
  if (typeof input.data.website === "string" && input.data.website.trim()) return reply(req, input, { ok: true }, 200, "/remove");
  const parsed = Body.safeParse(input.data);
  if (!parsed.success) return reply(req, input, { error: "bad_request", detail: issues(parsed.error) }, 400, "/remove");
  const ip = clientIp(req);
  // Fails closed: when the limiter cannot count, an anonymous write is refused rather than let through unmetered.
  const gate = await rateLimitStrict(`remove:${ip}`, 5, 60 * 60 * 1000);
  if (gate === "unavailable") return reply(req, input, { error: "unavailable", detail: "Requests cannot be stored right now — email contact@patronwire.com." }, 503, "/remove");
  if (gate === "limited") {
    return reply(req, input, { error: "rate_limited", detail: "Too many requests from this address — try again in an hour." }, 429, "/remove");
  }
  const b = parsed.data;
  if (!hasDatabase()) return reply(req, input, { error: "unavailable", detail: "Requests cannot be stored right now — email contact@patronwire.com." }, 503, "/remove");
  try {
    const [row] = await db()
      .insert(schema.optOuts)
      .values({ url: b.url, email: b.email.toLowerCase(), relation: b.relation ?? null, reason: b.reason || null, ip })
      .returning({ id: schema.optOuts.id });
    await notifyOwnerWithReply(
      `Removal request #${row.id}: ${b.url}`,
      `URL: ${b.url}\nFrom: ${b.email}\nRelation: ${b.relation ?? "not given"}\nIP: ${ip}\n\n${b.reason || "(no reason given)"}\n\nPromise: processed within 7 days. Handle it at ${new URL("/admin/messages", req.url).toString()}`,
      b.email,
      "removal",
    );
    return reply(req, input, { ok: true }, 200, "/remove");
  } catch (e) {
    await recordError("server", `removal form: ${errorMessage(e)}`, undefined, { route: "/api/remove" });
    return reply(req, input, { error: "failed", detail: "Could not send — email contact@patronwire.com instead." }, 500, "/remove");
  }
}
