import { z } from "zod";
import { db, schema } from "@/lib/db";
import { env, bearerOk } from "@/lib/env";
import { errorMessage, recordError } from "@/lib/errors";
import { spfVerdict } from "@/lib/admin/inboxAuth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY = 600_000;
/**
 * What is kept of a message (Neon has 1 GB; internal notes rule 3: no raw HTML). The inbox panel shows the text, the
 * headers and the verdicts; the HTML is only kept as a 20 KB excerpt for a look at the markup. Rows go after 30 days
 * (lib/intel/retention.ts).
 */
const INBOX_TEXT_MAX = 20_000;
const INBOX_HTML_MAX = 20_000;
const INBOX_HEADERS_MAX = 60;
const cap = (n: number) => z.string().transform((v) => v.slice(0, n));

const Body = z.object({
  to: cap(320),
  from: cap(320),
  subject: cap(1000).optional(),
  text: cap(INBOX_TEXT_MAX).optional(),
  html: cap(INBOX_HTML_MAX).optional(),
  headers: z
    .record(z.string(), z.string().transform((v) => v.slice(0, 4000)))
    .transform((h) => Object.fromEntries(Object.entries(h).slice(0, INBOX_HEADERS_MAX)))
    .optional(),
  auth: z.object({ spf: cap(40).optional(), dkim: cap(40).optional(), dmarc: cap(40).optional() }).optional(),
});

/**
 * Cloudflare mail worker (infra/workers/mail) → the test inbox (test@patronwire.com, +tags). Used to check our own
 * emails end to end (sign-in codes, alerts, digests) with the receiving server's SPF/DKIM/DMARC verdicts; shown in
 * /admin/inbox. Bearer INBOX_INGEST_SECRET.
 */
export async function POST(req: Request) {
  if (!bearerOk(req, env.inboxIngestSecret())) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY) return Response.json({ error: "too_large" }, { status: 413 });
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "bad_request" }, { status: 400 });
  const b = parsed.data;
  const auth = b.auth || b.headers?.["received-spf"] ? { ...b.auth, spf: spfVerdict(b.headers, b.auth?.spf) } : null;
  try {
    const [row] = await db()
      .insert(schema.inboxMessages)
      .values({ to: b.to, from: b.from, subject: b.subject ?? null, text: b.text ?? null, html: b.html ?? null, headers: b.headers ?? null, auth })
      .returning({ id: schema.inboxMessages.id });
    return Response.json({ ok: true, id: row.id }, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    await recordError("worker", `inbox ingest: ${errorMessage(e)}`, undefined, { route: "/api/inbox/ingest" });
    return Response.json({ error: "failed" }, { status: 500 });
  }
}
