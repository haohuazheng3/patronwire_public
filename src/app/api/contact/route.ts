import { z } from "zod";
import { db, hasDatabase, schema } from "@/lib/db";
import { rateLimitStrict, clientIp } from "@/lib/rate-limit";
import { errorMessage, recordError } from "@/lib/errors";
import { issues, readInput, reply } from "@/lib/admin/http";
import { notifyOwnerWithReply } from "@/lib/admin/notify";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TOPICS = ["general", "support", "billing", "data", "partnership", "press", "bug"] as const;

const Body = z.object({
  email: z.email().max(200),
  topic: z.preprocess((v) => (v === "" ? undefined : v), z.enum(TOPICS).optional()),
  message: z.string().trim().min(5).max(5000),
  /** Honeypot: hidden from people, filled in by bots. Non-empty → accepted and dropped. */
  website: z.string().max(500).optional(),
});

/**
 * POST /api/contact {email, topic?, message, website?} → {ok:true}. JSON from the contact form, or a plain form post
 * (303 back to /contact?ok=1). Stored in contact_messages (the inbox is /admin/messages — not Gmail), then the owner
 * is emailed with Reply-To set to the sender. 5 messages per IP per hour.
 * One of the few anonymous routes that write Neon (the message has to be stored). The limiter's in-memory gate
 * (lib/rate-limit.ts) refuses an address this instance has already seen 5 times before any database write.
 */
export async function POST(req: Request) {
  const input = await readInput(req, 32_000);
  if (!input) return reply(req, null, { error: "bad_request", detail: "unreadable body" }, 400, "/contact");
  if (typeof input.data.website === "string" && input.data.website.trim()) return reply(req, input, { ok: true }, 200, "/contact");
  const parsed = Body.safeParse(input.data);
  if (!parsed.success) return reply(req, input, { error: "bad_request", detail: issues(parsed.error) }, 400, "/contact");
  const ip = clientIp(req);
  // Fails closed: when the limiter cannot count, an anonymous write is refused rather than let through unmetered.
  const gate = await rateLimitStrict(`contact:${ip}`, 5, 60 * 60 * 1000);
  if (gate === "unavailable") return reply(req, input, { error: "unavailable", detail: "Messages cannot be stored right now — email contact@patronwire.com." }, 503, "/contact");
  if (gate === "limited") {
    return reply(req, input, { error: "rate_limited", detail: "Too many messages from this address — try again in an hour." }, 429, "/contact");
  }
  const b = parsed.data;
  if (!hasDatabase()) return reply(req, input, { error: "unavailable", detail: "Messages cannot be stored right now — email contact@patronwire.com." }, 503, "/contact");
  try {
    const [row] = await db()
      .insert(schema.contactMessages)
      .values({ email: b.email.toLowerCase(), topic: b.topic ?? null, message: b.message, ip })
      .returning({ id: schema.contactMessages.id });
    await notifyOwnerWithReply(
      `Contact (${b.topic ?? "general"}) from ${b.email}`,
      `From: ${b.email}\nTopic: ${b.topic ?? "general"}\nIP: ${ip}\nMessage #${row.id}\n\n${b.message}\n\n— Reply to this email to answer the sender. Inbox: ${new URL("/admin/messages", req.url).toString()}`,
      b.email,
      "contact",
    );
    return reply(req, input, { ok: true }, 200, "/contact");
  } catch (e) {
    await recordError("server", `contact form: ${errorMessage(e)}`, undefined, { route: "/api/contact" });
    return reply(req, input, { error: "failed", detail: "Could not send — email contact@patronwire.com instead." }, 500, "/contact");
  }
}
