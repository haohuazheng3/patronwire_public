import { eq } from "drizzle-orm";
import { db, hasDatabase, schema } from "@/lib/db";
import { env } from "@/lib/env";
import { logOps } from "@/lib/ops";
import { readUnsubscribeToken } from "@/lib/alerts/unsubscribe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const HEADERS = { "content-type": "text/html; charset=utf-8", "cache-control": "private, no-store", "x-robots-tag": "noindex, nofollow", "referrer-policy": "no-referrer" };

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);

/** A small standalone page in the site's look (no app shell: this link is opened from an email client). */
function page(title: string, body: string, status = 200): Response {
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)} · PatronWire</title>
<style>
:root{color-scheme:light dark}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f5f3ee;color:#17140f;font:16px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif;padding:24px;box-sizing:border-box}
@media (prefers-color-scheme:dark){body{background:#0d0c0b;color:#f3efe7}.card{background:#191714!important;border-color:#2b2823!important}.muted{color:#a39d92!important}}
.card{max-width:440px;width:100%;background:#fff;border:1px solid #e7e3da;border-radius:32px;padding:32px 28px;box-sizing:border-box}
h1{font-family:"Instrument Serif",Georgia,serif;font-weight:400;font-size:34px;line-height:1.05;margin:0 0 12px}
.muted{color:#7b756b;font-size:14px}
button,.btn{display:inline-block;border:0;border-radius:999px;padding:12px 20px;font:600 15px/1 inherit;font-family:inherit;cursor:pointer;text-decoration:none}
.primary{background:#f2542d;color:#fff}.ghost{background:transparent;color:inherit;box-shadow:inset 0 0 0 1px #d8d3c8}
.row{display:flex;gap:10px;flex-wrap:wrap;margin-top:20px}
</style></head><body><main class="card">${body}</main></body></html>`;
  return new Response(html, { status, headers: HEADERS });
}

const site = () => env.siteUrl();

function invalid(): Response {
  return page(
    "Link not valid",
    `<h1>This link is not valid</h1><p>It may have been cut off by your email app. You can switch alert emails off in your settings instead.</p><div class="row"><a class="btn primary" href="${esc(site())}/dashboard?tab=settings">Open settings</a></div>`,
    400,
  );
}

/**
 * GET: the confirmation page. It does not unsubscribe by itself: mail scanners open every link in an email, and a
 * GET that changes state would unsubscribe people who never clicked.
 */
export async function GET(req: Request) {
  const token = new URL(req.url).searchParams.get("token") ?? "";
  if (!readUnsubscribeToken(token)) return invalid();
  return page(
    "Unsubscribe",
    `<h1>Stop alert emails?</h1><p>You will no longer get instant alert emails or digests. Push notifications on your devices and your PatronWire inbox keep working.</p>
<form method="post" action="/api/me/unsubscribe?token=${encodeURIComponent(token)}"><div class="row"><button class="primary" type="submit">Unsubscribe</button><a class="btn ghost" href="${esc(site())}/dashboard?tab=settings">Keep emails</a></div></form>
<p class="muted" style="margin-top:20px">Account emails such as receipts are not affected.</p>`,
  );
}

/**
 * POST: unsubscribe. Two callers: the button above (form post → confirmation page) and mail clients' one-click
 * unsubscribe (RFC 8058: body "List-Unsubscribe=One-Click" → a plain 200). Idempotent. No rate limit: the token is
 * HMAC-signed (a forged one is refused above), the write can only switch emails off, and mailbox providers send
 * one-click requests from a few shared addresses and never retry a 429.
 */
export async function POST(req: Request) {
  const url = new URL(req.url);
  const token = url.searchParams.get("token") ?? "";
  const userId = readUnsubscribeToken(token);
  if (!userId) return invalid();
  if (hasDatabase()) {
    const rows = await db().update(schema.users).set({ emailOptOut: true }).where(eq(schema.users.id, userId)).returning({ id: schema.users.id });
    if (rows.length) await logOps("alerts", "info", "alert emails unsubscribed", { via: "link" }).catch(() => undefined);
  }
  const body = await req.text().catch(() => "");
  if (/List-Unsubscribe=One-Click/i.test(body)) return new Response("Unsubscribed", { status: 200, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
  return page(
    "Unsubscribed",
    `<h1>You are unsubscribed</h1><p>We will not send you alert emails or digests any more. Push notifications and your inbox keep working.</p><p class="muted">Changed your mind? Turn emails back on in your settings at any time.</p><div class="row"><a class="btn primary" href="${esc(site())}/dashboard?tab=settings&amp;unsubscribed=1">Open settings</a></div>`,
  );
}
