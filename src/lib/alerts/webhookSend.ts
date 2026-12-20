/**
 * Webhook delivery, the part with I/O: one POST to a member's URL, and the alert engine's step that sends a batch of
 * due matches to the webhooks of the rules they matched.
 *
 * The request (sendWebhook):
 *  - the URL is checked again as it was when saved (webhook.ts checkWebhookUrl: a row may predate a rule);
 *  - the host is resolved once and every address it has must be public (isPrivateAddress); the connection is then made
 *    to that very address (the socket's lookup answers with it), so a name that resolves differently a moment later
 *    (DNS rebinding) cannot move the request inside. TLS still verifies the certificate against the host name;
 *  - no redirect is followed (node:https never does): a 3xx is a failed delivery, not a second request to wherever
 *    it points;
 *  - five seconds in all; the answer is its status line: the body is not waited for, and dropped after a few kilobytes.
 * It never throws: the caller gets { ok, status, error }, and `error` never contains the URL (its path is a secret).
 *
 * The engine step (deliverRuleWebhooks) runs after a batch's push and email are settled, so it can neither delay nor
 * fail them. Which matches: the claimed ones (deliver.ts) or a sent digest's (digest.ts), so the engine's own claims
 * keep two cycles from posting the same match; and a match that was already posted to a URL (a 'sent' webhook row
 * in notifications for a rule with that URL) is not posted there again when it comes round a second time (an instant
 * alert whose push and email failed goes out with the digest later). A match two rules caught is posted once per
 * URL: twice when the rules post to different places, once when they share one. Only for a member whose plan has
 * webhooks now, and only for rules in force.
 */
import { lookup as dnsLookup } from "node:dns/promises";
import { request } from "node:https";
import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { env } from "@/lib/env";
import { errorMessage, recordError } from "@/lib/errors";
import { PLANS, type PlanId } from "@/lib/plans";
import { effectiveIds } from "./rules";
import type { EventView } from "./types";
import { WEBHOOK_MAX_ALERTS, capAlerts, checkWebhookUrl, isPrivateAddress, webhookAlert, webhookBody, webhookProviderId, type WebhookMessage } from "./webhook";
import { writeBack } from "./writeback";

export const WEBHOOK_TIMEOUT_MS = 5_000;
const MAX_RESPONSE_BYTES = 4_096;
const USER_AGENT = "PatronWire-Webhooks/1.0 (+https://patronwire.com)";

export interface ResolvedAddress { address: string; family: 4 | 6 }
export interface WebhookResult { ok: boolean; status: number | null; error: string | null; ms: number }

export interface WebhookDeps {
  /** Every address the host has. */
  resolve?: (host: string) => Promise<ResolvedAddress[]>;
  /** POSTs `body` to `url` over a connection to `address`; resolves with the HTTP status, rejects on a transport error. */
  post?: (url: URL, address: ResolvedAddress, body: string, timeoutMs: number) => Promise<number>;
  now?: () => number;
}

/** Only tests pass this: a local server cannot listen on 443 or hold a certificate a public CA signed. */
export interface TestTls { port?: number; ca?: string }

async function resolveAll(host: string): Promise<ResolvedAddress[]> {
  const found = await dnsLookup(host, { all: true, verbatim: true });
  return found.map((a) => ({ address: a.address, family: a.family === 6 ? 6 : 4 }));
}

/**
 * One https POST over a connection to `address`, whatever `url`'s host resolves to. Resolves with the status as soon
 * as the answer's head arrives; rejects on a transport error or when `timeoutMs` passes without one.
 */
export function httpsPost(url: URL, address: ResolvedAddress, body: string, timeoutMs: number, tls: TestTls = {}): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        method: "POST",
        host: url.hostname,
        servername: url.hostname,
        port: tls.port ?? 443,
        ...(tls.ca ? { ca: tls.ca } : {}),
        path: `${url.pathname}${url.search}`,
        // No keep-alive, no pooled socket: one connection per message, closed after it.
        agent: false,
        headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body), "user-agent": USER_AGENT, accept: "*/*" },
        signal: AbortSignal.timeout(timeoutMs),
        // The address that was checked, whatever the name resolves to now. Node asks for one address or for all.
        lookup: (_host, options, cb) => {
          const done = cb as (err: Error | null, address: string | { address: string; family: number }[], family?: number) => void;
          if (typeof options === "object" && options?.all) done(null, [{ address: address.address, family: address.family }]);
          else done(null, address.address, address.family);
        },
      },
      (res) => {
        resolve(res.statusCode ?? 0);
        // The body is of no use: let a short one finish (a clean close), cut a long or endless one off.
        let seen = 0;
        res.on("data", (chunk: Buffer) => {
          seen += chunk.length;
          if (seen > MAX_RESPONSE_BYTES) res.destroy();
        });
        res.on("error", () => undefined);
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}

/** `p`, or a TimeoutError once `ms` have passed (the lookup has no timeout of its own). */
function within<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error("timed out"), { name: "TimeoutError" })), ms);
  });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

/** Why a request failed, in words that are safe to store and show: never the URL. */
function transportError(e: unknown): string {
  const err = e as { name?: string; code?: string };
  if (err?.name === "TimeoutError" || err?.name === "AbortError" || err?.code === "ABORT_ERR") return "no answer within 5 seconds";
  if (err?.code === "ENOTFOUND" || err?.code === "EAI_AGAIN") return "the host name does not resolve";
  if (err?.code === "ECONNREFUSED") return "connection refused";
  if (err?.code === "ECONNRESET" || err?.code === "EPIPE") return "connection closed by the host";
  if (typeof err?.code === "string" && /CERT|TLS|SSL/.test(err.code)) return "the host's TLS certificate was not accepted";
  return "could not connect";
}

/** One POST. See the header: checked URL, public addresses only, pinned connection, no redirects, never throws. */
export async function sendWebhook(rawUrl: string, body: Record<string, unknown>, deps: WebhookDeps = {}): Promise<WebhookResult> {
  const now = deps.now ?? Date.now;
  const started = now();
  const fail = (error: string, status: number | null = null): WebhookResult => ({ ok: false, status, error, ms: now() - started });
  const check = checkWebhookUrl(rawUrl);
  if (!check.ok) return fail("the webhook URL is not allowed");
  // Five seconds for the name and the request together.
  let addresses: ResolvedAddress[];
  try {
    addresses = await within((deps.resolve ?? resolveAll)(check.url.hostname), WEBHOOK_TIMEOUT_MS);
  } catch (e) {
    return fail(transportError(e));
  }
  if (addresses.length === 0) return fail("the host name does not resolve");
  // Every address, not just the first: a name that answers with a public and a private one is not sent to at all.
  if (addresses.some((a) => isPrivateAddress(a.address))) return fail("the host resolves to a private or reserved address");
  let status: number;
  try {
    status = await (deps.post ?? httpsPost)(check.url, addresses[0], JSON.stringify(body), Math.max(1, WEBHOOK_TIMEOUT_MS - (now() - started)));
  } catch (e) {
    return fail(transportError(e));
  }
  if (status >= 200 && status < 300) return { ok: true, status, error: null, ms: now() - started };
  return fail(status >= 300 && status < 400 ? `HTTP ${status} (redirects are not followed)` : `HTTP ${status}`, status);
}

/* ------------------------------------------------------------------ the alert engine's step */

const { alertRules: r, notifications: n } = schema;

export interface WebhookItem { matchId: number; ruleIds: string[]; event: EventView }
export interface WebhookStats { posted: number; failed: number }

/**
 * Posts due matches to the webhooks of the rules they matched. Never throws; a failure is recorded on the matches'
 * webhook rows (and shown on the rule), never retried inside a cycle.
 */
export async function deliverRuleWebhooks(opts: { userId: string; plan: PlanId; items: WebhookItem[]; now: Date; deadline: number; deps?: WebhookDeps }): Promise<WebhookStats> {
  const stats: WebhookStats = { posted: 0, failed: 0 };
  const { userId, plan, now } = opts;
  if (!PLANS[plan].limits.webhooks) return stats;
  const items = opts.items.filter((x) => x.ruleIds.length > 0);
  if (items.length === 0) return stats;
  try {
    const d = db();
    // Every active rule of the member, not only the matched ones: which rules are in force depends on all of them.
    const rules = await d.select({ id: r.id, name: r.name, channels: r.channels, webhookUrl: r.webhookUrl, paused: r.paused, createdAt: r.createdAt }).from(r).where(and(eq(r.userId, userId), eq(r.active, true))).orderBy(r.createdAt, r.id);
    const inForce = effectiveIds(rules.filter((x) => !x.paused), PLANS[plan].limits.rules);
    const hooks = rules.filter((x) => inForce.has(x.id) && x.webhookUrl && x.channels.includes("webhook") && items.some((it) => it.ruleIds.includes(x.id)));
    if (hooks.length === 0) return stats;
    const done = await d
      .select({ matchId: n.matchId, providerId: n.providerId })
      .from(n)
      .where(and(eq(n.userId, userId), eq(n.channel, "webhook"), eq(n.status, "sent"), inArray(n.matchId, items.map((x) => x.matchId))));
    const posted = new Set(done.map((x) => `${x.matchId}:${x.providerId}`));
    const site = env.siteUrl();
    // Per URL, not per rule: what was posted for any rule that shares the URL was posted to it. Filled as this run
    // goes, so the second of two rules on one URL leaves out what the first has just been given (delivered or not:
    // an endpoint that refused a match a moment ago is not asked again in the same run).
    const reached = new Set<string>();
    for (const hook of hooks) {
      for (const it of items) if (posted.has(`${it.matchId}:${webhookProviderId(hook.id)}`)) reached.add(`${hook.webhookUrl}\n${it.matchId}`);
    }
    for (const hook of hooks) {
      const url = hook.webhookUrl!;
      const due = items.filter((it) => it.ruleIds.includes(hook.id) && !reached.has(`${url}\n${it.matchId}`));
      if (due.length === 0) continue;
      for (const it of due) reached.add(`${url}\n${it.matchId}`);
      const check = checkWebhookUrl(url);
      let result: WebhookResult;
      if (Date.now() > opts.deadline) result = { ok: false, status: null, error: "skipped: the alert run was out of time", ms: 0 };
      else if (!check.ok) result = { ok: false, status: null, error: "the webhook URL is not allowed", ms: 0 };
      else {
        const { shown, more } = capAlerts(due, WEBHOOK_MAX_ALERTS);
        const message: WebhookMessage = { rule: { id: hook.id, name: hook.name }, alerts: shown.map((it) => webhookAlert(it.matchId, it.event, site)), more, site, sentAt: now.toISOString() };
        result = await sendWebhook(url, webhookBody(check.kind, message), opts.deps);
      }
      if (result.ok) stats.posted++;
      else stats.failed++;
      const rows = due.map((it) => ({
        userId, matchId: it.matchId, channel: "webhook", status: result.ok ? "sent" : result.error?.startsWith("skipped") ? "skipped" : "failed",
        providerId: webhookProviderId(hook.id), error: result.ok ? null : (result.error ?? "failed").slice(0, 500), latencyMs: result.ms, createdAt: now,
      }));
      // The 'sent' rows are what keeps these matches from being posted again: retried, a second copy does no harm.
      await writeBack("webhook delivery not recorded", () => d.insert(n).values(rows), { route: "alerts/webhook", sample: { userId, ruleId: hook.id, matches: rows.length, sent: result.ok } });
    }
  } catch (e) {
    await recordError("cron", `webhook delivery failed: ${errorMessage(e)}`, { userId, matches: items.length }, { route: "alerts/webhook" });
  }
  return stats;
}
