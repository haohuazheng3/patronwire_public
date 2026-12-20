/**
 * Webhook delivery of alerts (Studio: lib/plans.ts limits.webhooks), the part without I/O: which URLs a rule may
 * post to, which addresses a post may reach, and what is posted. Sending is webhookSend.ts. Unit-tested in
 * tests/alerts/webhook.test.ts.
 *
 * A webhook URL is typed by a member and then requested by our servers, so it is treated as hostile twice:
 *  - when it is saved (checkWebhookUrl): https only, the default port, no credentials, a public host name: never an
 *    IP literal, localhost, or a name under a suffix that only resolves inside a network;
 *  - when it is used (isPrivateAddress, on what the name resolves to at that moment): a public-looking name can point
 *    at a loopback, private, link-local or metadata address, and can be changed after it was saved.
 *
 * What is posted depends on the host: Slack incoming webhooks take {text}, Discord webhooks {content}, anything else
 * gets JSON it can parse. One message carries one alert, or several when they are due together (a coalesced batch,
 * a digest). Nothing in a message comes from the YouTube Data API: an alert about a YouTube sponsorship names the
 * brand and the alert type and links to the member's inbox, without the channel, the title or the video link.
 */
import { BlockList, isIP } from "node:net";
import type { EventView } from "./types";

export const WEBHOOK_URL_MAX = 500;
/** Alerts spelled out in one message; the rest are a count and a link to the inbox. */
export const WEBHOOK_MAX_ALERTS = 20;
/** Discord refuses a content over 2,000 characters. */
const DISCORD_MAX = 1_900;

export type WebhookKind = "slack" | "discord" | "generic";

/** Suffixes that name something inside a network or nothing at all (RFC 2606, RFC 6761, RFC 6762, RFC 8375, common LAN names). */
const INTERNAL_SUFFIXES = ["localhost", "local", "localdomain", "internal", "intranet", "lan", "home", "corp", "private", "home.arpa", "test", "invalid", "example", "onion"];

export type WebhookUrlCheck = { ok: true; url: URL; kind: WebhookKind } | { ok: false; detail: string };

/** Is `raw` a URL a rule may post to? The detail is shown to the member. */
export function checkWebhookUrl(raw: unknown): WebhookUrlCheck {
  const bad = (detail: string): WebhookUrlCheck => ({ ok: false, detail });
  if (typeof raw !== "string" || !raw.trim()) return bad("webhook URL: paste the URL Slack, Discord or your tool gave you");
  const text = raw.trim();
  if (text.length > WEBHOOK_URL_MAX) return bad(`webhook URL: at most ${WEBHOOK_URL_MAX} characters`);
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return bad("webhook URL: not a valid URL");
  }
  if (url.protocol !== "https:") return bad("webhook URL: must start with https://");
  if (url.username || url.password) return bad("webhook URL: must not contain a user name or password");
  if (url.port && url.port !== "443") return bad("webhook URL: must use the standard https port");
  // WHATWG URL lower-cases the host and writes any numeric form (decimal, hex, octal, short) as dotted IPv4.
  const host = url.hostname.replace(/\.$/, "");
  if (!host) return bad("webhook URL: not a valid URL");
  if (host.startsWith("[") || isIP(host) !== 0) return bad("webhook URL: use a host name, not an IP address");
  if (!host.includes(".") || INTERNAL_SUFFIXES.some((s) => host === s || host.endsWith(`.${s}`))) return bad("webhook URL: must be a public host name");
  if (!/^[a-z0-9.-]+$/.test(host)) return bad("webhook URL: not a valid host name");
  // "example.com." is example.com: stored and requested without the dot (a certificate is issued for the name without it).
  if (url.hostname !== host) url.hostname = host;
  return { ok: true, url, kind: webhookKind(url) };
}

/** Which payload a host takes. Discord serves webhooks under /api/webhooks/ on its main, PTB and canary hosts. */
export function webhookKind(url: URL): WebhookKind {
  const host = url.hostname.toLowerCase();
  if (host === "hooks.slack.com") return "slack";
  if (/^(?:(?:ptb|canary)\.)?discord(?:app)?\.com$/.test(host) && url.pathname.startsWith("/api/webhooks/")) return "discord";
  return "generic";
}

/** How a saved URL is shown back: the host and the last four characters, never the secret path. */
export function maskWebhookUrl(raw: string): { host: string; hint: string } {
  try {
    const u = new URL(raw);
    const tail = (u.pathname + u.search).replace(/\/+$/, "");
    return { host: u.hostname, hint: tail.length > 4 ? `${u.hostname}/…${tail.slice(-4)}` : u.hostname };
  } catch {
    return { host: "", hint: "" };
  }
}

/* ------------------------------------------------------------------ addresses */

const blocked = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) blocked.addSubnet(net, prefix, "ipv4");
// ::/96 holds "::", "::1" and the deprecated IPv4-compatible form (::a.b.c.d). IPv4-mapped addresses (::ffff:a.b.c.d)
// are not listed: BlockList checks those against the IPv4 rules above, so a mapped public address stays reachable.
for (const [net, prefix] of [
  ["::", 96], ["64:ff9b::", 96], ["64:ff9b:1::", 48], ["100::", 64], ["2001::", 23], ["2001:db8::", 32],
  ["2002::", 16], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8],
] as const) blocked.addSubnet(net, prefix, "ipv6");

/**
 * May a webhook NOT be sent to this address? True for loopback, private, carrier-NAT, link-local (cloud metadata lives
 * at 169.254.169.254), multicast, reserved and documentation ranges, for IPv6 forms that carry an IPv4 address
 * (mapped to a private one, IPv4-compatible, NAT64, 6to4, Teredo), and for anything that is not an IP address at all.
 */
export function isPrivateAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return true;
  try {
    return blocked.check(address, family === 4 ? "ipv4" : "ipv6");
  } catch {
    return true;
  }
}

/* ------------------------------------------------------------------ payloads */

/** One alert as a webhook carries it. Built by webhookAlert; every field is one a message may show. */
export interface WebhookAlert {
  matchId: number;
  eventType: string;
  eventName: string;
  title: string;
  brand: { name: string; domain: string; url: string };
  creator: { name: string; platform: string; url: string } | null;
  program: { title: string; url: string } | null;
  evidenceUrl: string | null;
  detectedAt: string;
  payoutUsd: number | null;
  inferred: boolean;
  /** The match in the member's inbox. */
  url: string;
}

const isYouTube = (e: Pick<EventView, "platform" | "creator">) => e.platform === "youtube" || e.creator?.platform === "youtube";
const httpsOnly = (u: string | null | undefined) => (u && /^https:\/\//i.test(u) ? u : null);

/** What a message says about one match. See the header for what a YouTube sponsorship is reduced to. */
export function webhookAlert(matchId: number, e: EventView, site: string): WebhookAlert {
  const yt = isYouTube(e);
  return {
    matchId,
    eventType: e.kind,
    eventName: e.kindName,
    title: yt ? `${e.kindName}: ${e.brand.name}` : e.title,
    brand: { name: e.brand.name, domain: e.brand.domain, url: `${site}/brands/${e.brand.slug}` },
    creator: e.creator && !yt ? { name: e.creator.title, platform: e.creator.platform, url: `${site}/creators/${e.creator.slug}` } : null,
    program: e.program ? { title: e.program.title, url: e.program.url } : null,
    evidenceUrl: yt ? null : httpsOnly(e.evidenceUrl),
    detectedAt: e.occurredAt,
    payoutUsd: e.payoutUsd,
    inferred: e.inferred,
    url: `${site}/dashboard?tab=inbox&m=${matchId}&from=webhook`,
  };
}

export interface WebhookMessage {
  rule: { id: string; name: string };
  /** At most WEBHOOK_MAX_ALERTS. */
  alerts: WebhookAlert[];
  /** Matches due with these that are not spelled out. */
  more: number;
  site: string;
  sentAt: string;
  /** "Send test" from the rule list: says so, carries no alert. */
  test?: boolean;
}

/** Splits what is due for one rule into what a message spells out and a count of the rest. */
export function capAlerts<T>(items: T[], max = WEBHOOK_MAX_ALERTS): { shown: T[]; more: number } {
  return { shown: items.slice(0, max), more: Math.max(0, items.length - max) };
}

/** Slack mrkdwn: the three characters that start markup or an entity. */
const slackText = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const slackLink = (url: string, label: string) => `<${url.replace(/[<>|]/g, "")}|${slackText(label).replace(/\|/g, "/")}>`;
/** Discord markdown: characters that would start formatting, a mention or a link. */
const discordText = (s: string) => s.replace(/([\\*_~`|>@#\[\]()])/g, "\\$1");
const inboxUrl = (m: WebhookMessage) => `${m.site}/dashboard?tab=inbox&from=webhook`;
const inferredNote = (a: WebhookAlert) => (a.inferred ? " (inferred)" : "");

function slackBody(m: WebhookMessage): { text: string } {
  if (m.test) return { text: `:white_check_mark: PatronWire is connected. Alerts from the rule “${slackText(m.rule.name)}” will be posted here.` };
  const line = (a: WebhookAlert) =>
    `*${slackLink(a.brand.url, a.brand.name)}* · ${slackText(a.eventName)}${inferredNote(a)}\n${slackText(a.title)}\n${[a.evidenceUrl ? slackLink(a.evidenceUrl, "Source") : null, slackLink(a.url, "Open in PatronWire")].filter(Boolean).join(" · ")}`;
  const total = m.alerts.length + m.more;
  const parts = total > 1 ? [`*${total} new matches for “${slackText(m.rule.name)}”*`, ...m.alerts.map(line)] : [...m.alerts.map(line), `_Rule: ${slackText(m.rule.name)}_`];
  if (m.more > 0) parts.push(`…and ${m.more} more in ${slackLink(inboxUrl(m), "your PatronWire inbox")}`);
  return { text: parts.join("\n\n") };
}

function discordBody(m: WebhookMessage): { content: string; allowed_mentions: { parse: never[] } } {
  // allowed_mentions: a brand name or a title containing @everyone must not ping a server.
  const wrap = (content: string) => ({ content, allowed_mentions: { parse: [] as never[] } });
  if (m.test) return wrap(`✅ PatronWire is connected. Alerts from the rule “${discordText(m.rule.name)}” will be posted here.`);
  const line = (a: WebhookAlert) =>
    `**${discordText(a.brand.name)}** · ${discordText(a.eventName)}${inferredNote(a)}\n${discordText(a.title)}\n${[a.evidenceUrl ? `Source: <${a.evidenceUrl}>` : null, `<${a.url}>`].filter(Boolean).join(" · ")}`;
  const total = m.alerts.length + m.more;
  const head = total > 1 ? `**${total} new matches for “${discordText(m.rule.name)}”**` : null;
  const foot = (hidden: number) => (hidden > 0 ? `…and ${hidden} more in your PatronWire inbox: <${inboxUrl(m)}>` : total > 1 ? null : `Rule: ${discordText(m.rule.name)}`);
  // As many alerts as fit under Discord's limit; the rest join the count.
  let shown = m.alerts.length;
  for (;;) {
    const parts = [head, ...m.alerts.slice(0, shown).map(line), foot(m.more + m.alerts.length - shown)].filter(Boolean);
    const content = parts.join("\n\n");
    if (content.length <= DISCORD_MAX || shown <= 1) return wrap(content.slice(0, DISCORD_MAX));
    shown--;
  }
}

function genericBody(m: WebhookMessage) {
  return {
    type: m.test ? "patronwire.test" : "patronwire.alerts",
    version: 1,
    sentAt: m.sentAt,
    rule: m.rule,
    count: m.alerts.length + m.more,
    alerts: m.alerts.map((a) => ({
      id: a.matchId,
      eventType: a.eventType,
      eventName: a.eventName,
      title: a.title,
      inferred: a.inferred,
      brand: a.brand,
      creator: a.creator,
      program: a.program,
      evidenceUrl: a.evidenceUrl,
      detectedAt: a.detectedAt,
      payoutUsd: a.payoutUsd,
      url: a.url,
    })),
    more: m.more,
    inboxUrl: inboxUrl(m),
  };
}

/** The JSON body for a host kind. */
export function webhookBody(kind: WebhookKind, m: WebhookMessage): Record<string, unknown> {
  return kind === "slack" ? slackBody(m) : kind === "discord" ? discordBody(m) : genericBody(m);
}

/** notifications.provider_id of a webhook row: which rule's webhook the match went to. */
export const webhookProviderId = (ruleId: string) => `rule:${ruleId}`;
