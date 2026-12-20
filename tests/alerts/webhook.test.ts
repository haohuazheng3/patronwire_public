import { describe, expect, it } from "vitest";
import {
  WEBHOOK_MAX_ALERTS, capAlerts, checkWebhookUrl, isPrivateAddress, maskWebhookUrl, webhookAlert, webhookBody, webhookKind, webhookProviderId,
  type WebhookAlert, type WebhookMessage,
} from "@/lib/alerts/webhook";
import { channelsWith, checkRuleWebhook } from "@/lib/alerts/ruleInput";
import type { EventView } from "@/lib/alerts/types";

const SITE = "https://patronwire.com";

function event(over: Partial<EventView> = {}): EventView {
  return {
    id: 7, kind: "sponsorship", kindName: "New sponsorship", title: "Acme sponsored The Daily Build", occurredAt: "2026-12-20T09:00:00.000Z", confidence: 0.9,
    inferred: false, platform: "podcast", audienceBand: null, categories: ["ai-tools"], payoutUsd: null, payModel: null,
    brand: { id: 1, slug: "acme", name: "Acme", domain: "acme.com" },
    creator: { id: 2, slug: "the-daily-build", title: "The Daily Build", platform: "podcast", audienceBand: null },
    evidence: "This episode is brought to you by Acme.", evidenceUrl: "https://feeds.example.com/daily-build/ep-41", program: null,
    ...over,
  };
}

const alert = (over: Partial<EventView> = {}, matchId = 101): WebhookAlert => webhookAlert(matchId, event(over), SITE);
const message = (alerts: WebhookAlert[], over: Partial<WebhookMessage> = {}): WebhookMessage => ({
  rule: { id: "rl_1", name: "AI tools paying podcasts" }, alerts, more: 0, site: SITE, sentAt: "2026-12-20T09:07:00.000Z", ...over,
});

describe("checkWebhookUrl", () => {
  it.each([
    ["https://hooks.slack.com/services/T000/B000/XXXXXXXX", "slack"],
    ["https://discord.com/api/webhooks/123456/abc-DEF_ghi", "discord"],
    ["https://discordapp.com/api/webhooks/123456/abc", "discord"],
    ["https://ptb.discord.com/api/webhooks/1/a", "discord"],
    ["https://example.com/hooks/patronwire?token=abc", "generic"],
    ["https://hooks.zapier.com/hooks/catch/1/abc/", "generic"],
    ["https://api.example.co.uk:443/in", "generic"],
    ["  https://example.com/hook  ", "generic"],
    // Discord's host without its webhook path is just a website.
    ["https://discord.com/channels/1/2", "generic"],
  ])("accepts %s as %s", (url, kind) => {
    const c = checkWebhookUrl(url);
    expect(c.ok).toBe(true);
    if (c.ok) expect(c.kind).toBe(kind);
  });

  it.each([
    ["http://example.com/hook", "https://"],
    ["ftp://example.com/hook", "https://"],
    ["javascript:alert(1)", "https://"],
    ["file:///etc/passwd", "https://"],
    ["not a url", "valid URL"],
    ["", "paste"],
    ["https://user:pass@example.com/hook", "user name"],
    ["https://example.com:8443/hook", "port"],
    ["https://127.0.0.1/hook", "IP address"],
    ["https://10.0.0.5/hook", "IP address"],
    ["https://169.254.169.254/latest/meta-data/", "IP address"],
    ["https://8.8.8.8/hook", "IP address"],
    // Numeric forms the URL parser turns into dotted IPv4.
    ["https://2130706433/hook", "IP address"],
    ["https://0x7f.0.0.1/hook", "IP address"],
    ["https://0177.0.0.1/hook", "IP address"],
    ["https://127.1/hook", "IP address"],
    ["https://[::1]/hook", "IP address"],
    ["https://[fd00::1]/hook", "IP address"],
    ["https://[::ffff:10.0.0.1]/hook", "IP address"],
    ["https://localhost/hook", "public host"],
    ["https://LOCALHOST/hook", "public host"],
    ["https://foo.localhost/hook", "public host"],
    ["https://intranet/hook", "public host"],
    ["https://db.internal/hook", "public host"],
    ["https://metadata.google.internal/computeMetadata/v1/", "public host"],
    ["https://printer.local/hook", "public host"],
    ["https://router.lan/hook", "public host"],
    ["https://nas.home.arpa/hook", "public host"],
    ["https://app.corp/hook", "public host"],
    ["https://svc.test/hook", "public host"],
    ["https://localhost./hook", "public host"],
    ["https://db.internal./hook", "public host"],
  ])("refuses %s", (url, why) => {
    const c = checkWebhookUrl(url);
    expect(c.ok).toBe(false);
    if (!c.ok) expect(c.detail).toContain(why);
  });

  it("refuses anything that is not a string, and a URL over 500 characters", () => {
    expect(checkWebhookUrl(null).ok).toBe(false);
    expect(checkWebhookUrl(42).ok).toBe(false);
    expect(checkWebhookUrl({ url: "https://example.com" }).ok).toBe(false);
    const long = `https://example.com/${"a".repeat(500)}`;
    const c = checkWebhookUrl(long);
    expect(c.ok).toBe(false);
    if (!c.ok) expect(c.detail).toContain("500");
    expect(checkWebhookUrl(`https://example.com/${"a".repeat(480)}`).ok).toBe(true);
  });

  it("drops the trailing dot of a fully qualified name", () => {
    const c = checkWebhookUrl("https://Hooks.Slack.com./services/T/B/X");
    expect(c).toMatchObject({ ok: true, kind: "slack" });
    if (c.ok) expect(c.url.href).toBe("https://hooks.slack.com/services/T/B/X");
  });

  it("tells the host kinds apart by host and path only", () => {
    expect(webhookKind(new URL("https://hooks.slack.com/services/T/B/X"))).toBe("slack");
    expect(webhookKind(new URL("https://hooks.slack.com.evil.example/services/T/B/X"))).toBe("generic");
    expect(webhookKind(new URL("https://evil.example/?u=hooks.slack.com"))).toBe("generic");
    expect(webhookKind(new URL("https://notdiscord.com/api/webhooks/1/a"))).toBe("generic");
  });
});

describe("isPrivateAddress (what a webhook host may resolve to)", () => {
  it.each([
    "127.0.0.1", "127.255.255.254", "0.0.0.0", "10.0.0.1", "10.255.255.255", "172.16.0.1", "172.31.255.255", "192.168.1.1",
    "169.254.169.254", "169.254.0.1", "100.64.0.1", "100.127.255.255", "192.0.0.1", "192.0.2.10", "198.18.0.1", "198.51.100.7",
    "203.0.113.9", "224.0.0.1", "239.255.255.250", "240.0.0.1", "255.255.255.255",
    "::", "::1", "::127.0.0.1", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "::ffff:169.254.169.254", "::ffff:7f00:1", "::ffff:a00:1",
    "fe80::1", "fe80::1%lo0", "fc00::1", "fd12:3456:789a::1", "ff02::1", "64:ff9b::7f00:1", "64:ff9b::a9fe:a9fe", "2002:7f00:1::1",
    "2001:db8::1", "2001::1", "100::1",
    // Not an address at all.
    "", "localhost", "example.com", "999.1.1.1", "1.2.3",
  ])("blocks %s", (address) => {
    expect(isPrivateAddress(address)).toBe(true);
  });

  it.each([
    "8.8.8.8", "1.1.1.1", "34.117.59.81", "172.15.255.255", "172.32.0.1", "100.63.255.255", "100.128.0.1", "169.253.255.255", "192.167.255.255",
    "198.17.255.255", "198.20.0.1", "223.255.255.254", "::ffff:8.8.8.8", "2606:4700:4700::1111", "2a00:1450:4001:81b::200e", "2001:4860:4860::8888",
  ])("allows %s", (address) => {
    expect(isPrivateAddress(address)).toBe(false);
  });
});

describe("payloads", () => {
  it("Slack: {text} in mrkdwn, links to the brand page, the source and the inbox, markup in names escaped", () => {
    const body = webhookBody("slack", message([alert({ brand: { id: 1, slug: "acme", name: "Acme <b>&Co</b>", domain: "acme.com" } })]));
    expect(Object.keys(body)).toEqual(["text"]);
    const text = body.text as string;
    expect(text).toContain("*<https://patronwire.com/brands/acme|Acme &lt;b&gt;&amp;Co&lt;/b&gt;>*");
    expect(text).toContain("New sponsorship");
    expect(text).toContain("Acme sponsored The Daily Build");
    expect(text).toContain("<https://feeds.example.com/daily-build/ep-41|Source>");
    expect(text).toContain("<https://patronwire.com/dashboard?tab=inbox&m=101&from=webhook|Open in PatronWire>");
    expect(text).toContain("_Rule: AI tools paying podcasts_");
  });

  it("Discord: {content} under 2,000 characters, mentions switched off, markdown in names escaped", () => {
    const body = webhookBody("discord", message([alert({ title: "@everyone free *money* [here](https://evil.example)" })]));
    expect(Object.keys(body).sort()).toEqual(["allowed_mentions", "content"]);
    expect(body.allowed_mentions).toEqual({ parse: [] });
    const content = body.content as string;
    expect(content).toContain("**Acme**");
    expect(content).toContain("\\@everyone free \\*money\\* \\[here\\]\\(https://evil.example\\)");
    expect(content).toContain("Source: <https://feeds.example.com/daily-build/ep-41>");
    expect(content).toContain("<https://patronwire.com/dashboard?tab=inbox&m=101&from=webhook>");
    expect(content.length).toBeLessThanOrEqual(2000);
  });

  it("Discord: a long batch is cut to what fits and the rest is counted", () => {
    const alerts = Array.from({ length: 20 }, (_, i) => alert({ title: `Sponsorship number ${i} ${"x".repeat(150)}` }, 200 + i));
    const content = webhookBody("discord", message(alerts)).content as string;
    expect(content.length).toBeLessThanOrEqual(1900);
    expect(content).toContain("**20 new matches for “AI tools paying podcasts”**");
    const shown = (content.match(/Sponsorship number/g) ?? []).length;
    expect(shown).toBeGreaterThan(0);
    expect(shown).toBeLessThan(20);
    expect(content).toContain(`…and ${20 - shown} more in your PatronWire inbox`);
  });

  it("generic: JSON with the event type, brand, brand page, evidence link, detection time and rule", () => {
    const body = webhookBody("generic", message([alert({ payoutUsd: 500, program: { slug: "acme-creators", title: "Acme Creators", url: "https://acme.com/creators", applyUrl: null } })]));
    expect(body).toEqual({
      type: "patronwire.alerts",
      version: 1,
      sentAt: "2026-12-20T09:07:00.000Z",
      rule: { id: "rl_1", name: "AI tools paying podcasts" },
      count: 1,
      alerts: [{
        id: 101,
        eventType: "sponsorship",
        eventName: "New sponsorship",
        title: "Acme sponsored The Daily Build",
        inferred: false,
        brand: { name: "Acme", domain: "acme.com", url: "https://patronwire.com/brands/acme" },
        creator: { name: "The Daily Build", platform: "podcast", url: "https://patronwire.com/creators/the-daily-build" },
        program: { title: "Acme Creators", url: "https://acme.com/creators" },
        evidenceUrl: "https://feeds.example.com/daily-build/ep-41",
        detectedAt: "2026-12-20T09:00:00.000Z",
        payoutUsd: 500,
        url: "https://patronwire.com/dashboard?tab=inbox&m=101&from=webhook",
      }],
      more: 0,
      inboxUrl: "https://patronwire.com/dashboard?tab=inbox&from=webhook",
    });
  });

  it("several alerts in one message: a heading with the total, each alert, and the rest as a count", () => {
    const m = message([alert({}, 1), alert({ brand: { id: 3, slug: "zeta", name: "Zeta", domain: "zeta.io" } }, 2)], { more: 5 });
    const slack = webhookBody("slack", m).text as string;
    expect(slack).toContain("*7 new matches for “AI tools paying podcasts”*");
    expect(slack).toContain("…and 5 more in <https://patronwire.com/dashboard?tab=inbox&from=webhook|your PatronWire inbox>");
    const generic = webhookBody("generic", m) as { count: number; more: number; alerts: unknown[] };
    expect(generic.count).toBe(7);
    expect(generic.more).toBe(5);
    expect(generic.alerts).toHaveLength(2);
  });

  it("an inferred sponsorship is marked as inferred in every format", () => {
    const m = message([alert({ inferred: true })]);
    expect(webhookBody("slack", m).text as string).toContain("(inferred)");
    expect(webhookBody("discord", m).content as string).toContain("(inferred)");
    expect((webhookBody("generic", m) as { alerts: { inferred: boolean }[] }).alerts[0].inferred).toBe(true);
  });

  it("the test message says it is a test and carries no alert", () => {
    const m = message([], { test: true });
    expect(webhookBody("slack", m).text as string).toContain("PatronWire is connected");
    expect(webhookBody("discord", m).content as string).toContain("PatronWire is connected");
    expect(webhookBody("generic", m)).toMatchObject({ type: "patronwire.test", count: 0, alerts: [] });
  });

  it("a YouTube sponsorship is reduced to the brand and the alert type: no channel, title or video link leaves", () => {
    const yt = alert({
      platform: "youtube", title: "Acme sponsored MrCoolChannel: “My secret video title”", evidenceUrl: "https://www.youtube.com/watch?v=abc123",
      creator: { id: 9, slug: "mrcoolchannel", title: "MrCoolChannel", platform: "youtube", audienceBand: "mid" },
    });
    expect(yt.creator).toBeNull();
    expect(yt.evidenceUrl).toBeNull();
    expect(yt.title).toBe("New sponsorship: Acme");
    for (const kind of ["slack", "discord", "generic"] as const) {
      const text = JSON.stringify(webhookBody(kind, message([yt])));
      for (const leak of ["MrCoolChannel", "mrcoolchannel", "secret video", "youtube.com", "abc123"]) expect(text).not.toContain(leak);
      expect(text).toContain("Acme");
    }
  });

  it("an evidence link that is not https is left out", () => {
    expect(alert({ evidenceUrl: "http://feeds.example.com/x" }).evidenceUrl).toBeNull();
    expect(alert({ evidenceUrl: "javascript:alert(1)" }).evidenceUrl).toBeNull();
    expect(alert({ evidenceUrl: null }).evidenceUrl).toBeNull();
  });

  it("caps what one message spells out", () => {
    const { shown, more } = capAlerts(Array.from({ length: 53 }, (_, i) => i));
    expect(shown).toHaveLength(WEBHOOK_MAX_ALERTS);
    expect(more).toBe(53 - WEBHOOK_MAX_ALERTS);
    expect(capAlerts([1, 2])).toEqual({ shown: [1, 2], more: 0 });
  });
});

describe("how a saved webhook is shown and recorded", () => {
  it("shows the host and the last four characters, never the path", () => {
    expect(maskWebhookUrl("https://hooks.slack.com/services/T000/B000/SECRETa1B2")).toEqual({ host: "hooks.slack.com", hint: "hooks.slack.com/…a1B2" });
    expect(maskWebhookUrl("https://example.com/")).toEqual({ host: "example.com", hint: "example.com" });
    expect(maskWebhookUrl("nonsense")).toEqual({ host: "", hint: "" });
    expect(JSON.stringify(maskWebhookUrl("https://hooks.slack.com/services/T000/B000/SECRETa1B2"))).not.toContain("SECRET");
  });

  it("records which rule a delivery belongs to", () => {
    expect(webhookProviderId("rl_abc")).toBe("rule:rl_abc");
  });
});

describe("checkRuleWebhook (the plan gate on a rule's webhook)", () => {
  const URL_OK = "https://hooks.slack.com/services/T000/B000/XXXX";

  it("Studio may set one; the stored URL is the parsed one", () => {
    expect(checkRuleWebhook("studio", `  ${URL_OK}  `)).toEqual({ ok: true, change: { webhookUrl: URL_OK } });
  });

  it.each(["free", "scout", "pro"] as const)("%s may not: refused as a plan limit before the URL is even looked at", (plan) => {
    expect(checkRuleWebhook(plan, URL_OK)).toEqual({ ok: false, reason: "plan" });
    expect(checkRuleWebhook(plan, "http://127.0.0.1/")).toEqual({ ok: false, reason: "plan" });
  });

  it("Studio with a URL that is not allowed: refused with the reason", () => {
    const c = checkRuleWebhook("studio", "https://127.0.0.1/hook");
    expect(c).toMatchObject({ ok: false, reason: "invalid" });
  });

  it("removing is allowed on every plan, and leaving it out changes nothing", () => {
    for (const plan of ["free", "scout", "pro", "studio"] as const) {
      expect(checkRuleWebhook(plan, null)).toEqual({ ok: true, change: { webhookUrl: null } });
      expect(checkRuleWebhook(plan, "  ")).toEqual({ ok: true, change: { webhookUrl: null } });
      expect(checkRuleWebhook(plan, undefined)).toEqual({ ok: true, change: null });
    }
  });

  it("keeps the webhook channel in step with the URL", () => {
    expect(channelsWith(["push", "email"], true)).toEqual(["push", "email", "webhook"]);
    expect(channelsWith(["push", "email", "webhook"], true)).toEqual(["push", "email", "webhook"]);
    expect(channelsWith(["push", "webhook", "email"], false)).toEqual(["push", "email"]);
    expect(channelsWith([], false)).toEqual([]);
  });
});
