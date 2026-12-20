/**
 * PatronWire mail worker (patronwire-mail).
 *
 *  email()     Cloudflare Email Routing hands over mail for test@patronwire.com (+tags). It is parsed and
 *              POSTed to APP_URL/api/inbox/ingest (bearer INBOX_INGEST_SECRET) with the receiving server's
 *              SPF/DKIM/DMARC verdicts, so /admin/inbox can check our own emails end to end. Never rejects mail.
 *  fetch()     POST /notify (bearer MAIL_WORKER_TOKEN) emails the owner through the send_email binding
 *              (Cloudflare Email Sending to the verified owner address: free, no third party). The site, the deep
 *              health check and the hourly uptime check (both GitHub Actions) call it. POST /probe (same bearer)
 *              runs src/probe.ts on demand: shallow GET APP_URL/api/health (never wakes the database), 15 s
 *              timeout, one retry; it emails the owner when the site goes down, every 6 hours while it stays down,
 *              and once when it is back. GET /health → 200.
 *  scheduled() Runs the same probe, but only when a cron trigger is attached, and none is: the Workers Free plan
 *              allows 5 cron triggers per account and this account has none to spare. This worker is therefore not
 *              what watches the site; the hourly uptime workflow of the public repository is.
 *
 * Probe state (down since / last email) is one small JSON object. With an R2 bucket bound as STATE it lives at
 * ops/uptime-probe.json. Without the binding it is kept in the Cache API, which is best effort only: a cache entry
 * stays in the data centre that wrote it, so the 6-hour limit and the recovery email can be missed when two calls
 * land in different data centres. Enough for an on-demand call; a schedule would need the bucket.
 *
 * Written for the Workers Free plan: 10 ms CPU per invocation is plenty (one parse or one small JSON, the rest is
 * waiting on fetch).
 */
import PostalMime from "postal-mime";
import { EmailMessage } from "cloudflare:email";
import { runProbe, type ProbeOutcome, type ProbeState, type StateStore } from "./probe";

export interface Env {
  APP_URL: string;
  OWNER_EMAIL: string;
  INBOX_INGEST_SECRET: string;
  MAIL_WORKER_TOKEN: string;
  OWNER_MAIL: { send(message: EmailMessage): Promise<void> };
  /** Optional R2 bucket for the probe state. Unbound (the deployed configuration): Cache API, best effort. */
  STATE?: R2Bucket;
}

const FROM = "alerts@patronwire.com";
const FROM_DISPLAY = "PatronWire Ops";
const MAX_BODY = 200_000;
/** Next to the site's own ops/heartbeat.json and ops/watchdog-alerted.json in the same bucket. */
const STATE_KEY = "ops/uptime-probe.json";
/** Cache API fallback: the key only has to be a URL; the entry expires after a week untouched. */
const STATE_CACHE_URL = "https://patronwire-mail.internal/uptime-probe-state";
const STATE_CACHE_TTL_SECONDS = 7 * 24 * 60 * 60;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
}
function bearerOk(req: Request, secret: string | undefined) {
  if (!secret) return false;
  const h = req.headers.get("authorization") ?? "";
  const t = h.startsWith("Bearer ") ? h.slice(7).trim() : "";
  if (t.length !== secret.length) return false;
  let d = 0;
  for (let i = 0; i < t.length; i++) d |= t.charCodeAt(i) ^ secret.charCodeAt(i);
  return d === 0;
}
function b64(s: string) { const b = new TextEncoder().encode(s); let x = ""; for (const c of b) x += String.fromCharCode(c); return btoa(x); }
function wrap76(s: string) { const o: string[] = []; for (let i = 0; i < s.length; i += 76) o.push(s.slice(i, i + 76)); return o.join("\r\n"); }
function hw(s: string) { return /^[\x20-\x7e]*$/.test(s) ? s : `=?utf-8?B?${b64(s)}?=`; }
function mime(to: string, subject: string, text: string, replyTo?: string) {
  const h = [
    `From: ${FROM_DISPLAY} <${FROM}>`, `To: <${to}>`,
    ...(replyTo && /^[^\s<>@]+@[^\s<>@]+$/.test(replyTo) ? [`Reply-To: <${replyTo}>`] : []),
    `Subject: ${hw(subject.replace(/[\r\n]+/g, " ").slice(0, 900))}`, `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${crypto.randomUUID()}@patronwire.com>`, "MIME-Version: 1.0", "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: base64", "Auto-Submitted: auto-generated",
  ];
  return `${h.join("\r\n")}\r\n\r\n${wrap76(b64(text))}\r\n`;
}
async function sendOwner(env: Env, subject: string, text: string, replyTo?: string) {
  await env.OWNER_MAIL.send(new EmailMessage(FROM, env.OWNER_EMAIL, mime(env.OWNER_EMAIL, subject, text, replyTo)));
}
function verdict(auth: string, m: "spf" | "dkim" | "dmarc") { const r = new RegExp(`\\b${m}=([a-z]+)`, "i").exec(auth); return r ? r[1].toLowerCase() : undefined; }

interface IncomingEmail { readonly from: string; readonly to: string; readonly headers: Headers; readonly raw: ReadableStream<Uint8Array>; readonly rawSize: number }

async function ingest(message: IncomingEmail, env: Env) {
  const parsed = await PostalMime.parse(message.raw);
  const auth = message.headers.get("authentication-results") ?? "";
  const headers: Record<string, string> = {};
  for (const k of ["from", "to", "subject", "date", "message-id", "in-reply-to", "references", "authentication-results", "received-spf", "dkim-signature"]) {
    const v = message.headers.get(k); if (v) headers[k] = v.slice(0, 4000);
  }
  const body = {
    to: message.to, from: message.from, subject: parsed.subject ?? "", text: (parsed.text ?? "").slice(0, MAX_BODY), html: (parsed.html ?? "").slice(0, MAX_BODY), headers,
    auth: { spf: verdict(auth, "spf"), dkim: verdict(auth, "dkim"), dmarc: verdict(auth, "dmarc") },
  };
  const res = await fetch(`${env.APP_URL}/api/inbox/ingest`, { method: "POST", headers: { authorization: `Bearer ${env.INBOX_INGEST_SECRET}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok) console.error("ingest failed", res.status, await res.text().catch(() => ""));
}

const worker = {
  async email(message: IncomingEmail, env: Env) {
    try {
      const local = message.to.split("@")[0].toLowerCase();
      if (local === "test" || local.startsWith("test+")) await ingest(message, env);
      else console.log("dropped unrouted address", message.to);
    } catch (e) { console.error("email handler failed", e); }
  },

  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (req.method === "GET" && url.pathname === "/health") return json({ ok: true, service: "patronwire-mail" });
    if (req.method === "POST" && url.pathname === "/notify") {
      if (!bearerOk(req, env.MAIL_WORKER_TOKEN)) return json({ error: "unauthorized" }, 401);
      const b = (await req.json().catch(() => null)) as { subject?: string; text?: string; replyTo?: string } | null;
      if (!b?.subject || !b?.text) return json({ error: "subject and text required" }, 400);
      await sendOwner(env, b.subject, b.text.slice(0, 20000), b.replyTo);
      return json({ ok: true });
    }
    if (req.method === "POST" && url.pathname === "/probe") {
      if (!bearerOk(req, env.MAIL_WORKER_TOKEN)) return json({ error: "unauthorized" }, 401);
      return json(await probe(env));
    }
    return json({ error: "not found" }, 404);
  },

  async scheduled(_c: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(probe(env).then((r) => console.log("uptime probe", JSON.stringify(r))));
  },
};

export default worker;

function r2State(bucket: R2Bucket): StateStore {
  return {
    async load() {
      const hit = await bucket.get(STATE_KEY);
      return hit ? ((await hit.json()) as ProbeState) : null;
    },
    async save(state) {
      await bucket.put(STATE_KEY, JSON.stringify(state), { httpMetadata: { contentType: "application/json" } });
    },
  };
}

function cacheState(): StateStore {
  // `caches.default` is the Workers global cache; the DOM lib's CacheStorage type does not know it.
  const cache = (caches as unknown as { default: Cache }).default;
  return {
    async load() {
      const hit = await cache.match(STATE_CACHE_URL);
      return hit ? ((await hit.json()) as ProbeState) : null;
    },
    async save(state) {
      await cache.put(STATE_CACHE_URL, new Response(JSON.stringify(state), { headers: { "content-type": "application/json", "cache-control": `max-age=${STATE_CACHE_TTL_SECONDS}` } }));
    },
  };
}

function probe(env: Env): Promise<ProbeOutcome> {
  return runProbe({
    url: `${env.APP_URL.replace(/\/$/, "")}/api/health`,
    fetch: (url, init) => fetch(url, init),
    mail: (subject, text) => sendOwner(env, subject, text),
    state: env.STATE ? r2State(env.STATE) : cacheState(),
  });
}
