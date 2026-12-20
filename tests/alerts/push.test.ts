import { describe, expect, it } from "vitest";
import { batchPayload, declarativeBody, digestPayload, matchPayload, pushMessagesFor, pushModeFor, testPayload } from "@/lib/push/payload";
import { deviceLabel, hasMobileDevice, phoneConfirms, phonesQuiet, platformFromUA } from "@/lib/push/platform";
import { ANON_FORGET_PER_INSTANCE, ANON_FORGET_PER_IP, MEMBER_FORGET_LIMIT, classifyPushFailure, decideSubscribeWrite, endpointHash, forgetGate, isPushServiceEndpoint, publicPushError, pushTopic, resyncDecision } from "@/lib/push/policy";
import { readReceipt, receiptToken, receivedAt } from "@/lib/push/receipt";

const now = new Date("2026-12-19T12:00:00Z");
const IPHONE_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1";

describe("payloads", () => {
  it("builds a match banner with a unique tag and https-only evidence", () => {
    const p = matchPayload({ matchId: 42, title: "Example Co pays a 4k-listener podcast", kindName: "Pays creators under 100k", reason: "Matches your rule “Small pods”", evidenceUrl: "http://insecure.example" }, now);
    expect(p.kind).toBe("match");
    expect(p.url).toBe("/dashboard?tab=inbox&m=42&from=push");
    expect(p.body.startsWith("Pays creators under 100k · ")).toBe(true);
    expect(p.data?.evidenceUrl).toBeUndefined();
    const later = matchPayload({ matchId: 42, title: "x", kindName: "k", reason: "r" }, new Date(now.getTime() + 1000));
    expect(later.tag).not.toBe(p.tag);
    expect(JSON.stringify(p).length).toBeLessThan(1500);
  });

  it("counts a batch and a digest", () => {
    const b = batchPayload("user_abc", ["A", "B", "C", "D"], now);
    expect(b.title).toBe("4 new matches");
    expect(b.body).toBe("A · B · and 2 more");
    expect(digestPayload("user_abc", "weekly", 1, now).body).toBe("1 new match — tap to see it.");
    expect(digestPayload("user_abc", "daily", 5, now).title).toBe("Your daily digest is ready");
    expect(testPayload({ device: "iPhone", now }).body).toContain("12:00:00 UTC");
  });

  it("speaks declarative Web Push to new iPhones, with a receipt companion", () => {
    const row = { platform: "ios", standalone: true, userAgent: IPHONE_UA, pushMode: null, createdAt: now, lastSentAt: null, lastDeliveredAt: null };
    expect(pushModeFor(row, now)).toBe(2);
    const p = matchPayload({ matchId: 1, title: "t", kindName: "k", reason: "r" }, now);
    const msgs = pushMessagesFor(row, p, "rcpt", "https://patronwire.com", now);
    expect(msgs).toHaveLength(2);
    expect(JSON.parse(msgs[0].body)).toMatchObject({ web_push: 8030, notification: { navigate: "https://patronwire.com/dashboard?tab=inbox&m=1&from=push" } });
    expect(msgs[1].companion).toBe(true);
    expect(JSON.parse(declarativeBody(p, "https://patronwire.com")).notification.title).toBe("t");
    const android = { ...row, platform: "android", userAgent: "Mozilla/5.0 (Linux; Android 15) Chrome/131.0 Mobile" };
    expect(pushModeFor(android, now)).toBe(0);
    expect(JSON.parse(pushMessagesFor(android, p, "rcpt", "https://patronwire.com", now)[0].body).r).toBe("rcpt");
  });
});

describe("phones that stopped confirming", () => {
  it("still send a quiet phone the receipt companion, so it can ever confirm again", () => {
    const day = 86_400_000;
    // Pushes kept going out for a fortnight and none came back confirmed: reported as mode 1.
    const quiet = { platform: "ios", standalone: true, userAgent: IPHONE_UA, pushMode: null, createdAt: new Date(now.getTime() - 60 * day), lastSentAt: new Date(now.getTime() - day), lastDeliveredAt: new Date(now.getTime() - 14 * day) };
    expect(pushModeFor(quiet, now)).toBe(1);
    const p = matchPayload({ matchId: 7, title: "t", kindName: "k", reason: "r" }, now);
    const msgs = pushMessagesFor(quiet, p, "rcpt", "https://patronwire.com", now);
    expect(msgs).toHaveLength(2);
    expect(msgs[1].companion).toBe(true);
    expect(JSON.parse(msgs[1].body).r).toBe("rcpt");
    // A device forced to banners alone never gets one; a test push never does either.
    expect(pushMessagesFor({ ...quiet, pushMode: 1 }, p, "rcpt", "https://patronwire.com", now)).toHaveLength(1);
    expect(pushMessagesFor(quiet, testPayload({ now }), "rcpt", "https://patronwire.com", now)).toHaveLength(1);
    // A phone that confirmed yesterday needs no companion for a few days.
    expect(pushMessagesFor({ ...quiet, lastDeliveredAt: new Date(now.getTime() - day) }, p, "rcpt", "https://patronwire.com", now)).toHaveLength(1);
  });
});

describe("push service endpoints", () => {
  it("accepts the Web Push services browsers use", () => {
    expect(isPushServiceEndpoint("https://fcm.googleapis.com/fcm/send/abc:APA91b")).toBe(true);
    expect(isPushServiceEndpoint("https://updates.push.services.mozilla.com/wpush/v2/gAAAA")).toBe(true);
    expect(isPushServiceEndpoint("https://web.push.apple.com/QWERTY")).toBe(true);
    expect(isPushServiceEndpoint("https://wns2-par02p.notify.windows.com/w/?token=BQYAAA")).toBe(true);
  });

  it("refuses any other host, plain http, odd ports and credentials in the URL", () => {
    expect(isPushServiceEndpoint("https://10.0.0.5:8443/admin")).toBe(false);
    expect(isPushServiceEndpoint("https://internal.example/")).toBe(false);
    expect(isPushServiceEndpoint("http://fcm.googleapis.com/fcm/send/abc")).toBe(false);
    expect(isPushServiceEndpoint("https://fcm.googleapis.com:8443/fcm/send/abc")).toBe(false);
    expect(isPushServiceEndpoint("https://user:pw@fcm.googleapis.com/fcm/send/abc")).toBe(false);
    expect(isPushServiceEndpoint("https://fcm.googleapis.com.evil.example/x")).toBe(false);
    expect(isPushServiceEndpoint("https://evilnotify.windows.com/x")).toBe(false);
    expect(isPushServiceEndpoint("https://notify.windows.com/x")).toBe(false);
    expect(isPushServiceEndpoint("not a url")).toBe(false);
  });

  it("reports a failed test push by its class, never the push service's raw answer", () => {
    expect(publicPushError(null)).toBeNull();
    expect(publicPushError("410 push subscription has unsubscribed or expired.")).toBe("the device no longer accepts notifications");
    expect(publicPushError("403 Forbidden: secret detail from 10.0.0.5")).toBe("the push service rejected the message");
    expect(publicPushError("? connect ETIMEDOUT 10.0.0.5:8443")).toBe("the push service did not answer in time; try again");
    expect(publicPushError("302 Found")).toBe("the push service did not accept the message");
  });
});

describe("platform", () => {
  it("detects platforms and labels devices", () => {
    expect(platformFromUA(IPHONE_UA)).toBe("ios");
    expect(platformFromUA("Mozilla/5.0 (Linux; Android 15) Chrome/131.0 Mobile")).toBe("android");
    expect(deviceLabel({ platform: "ios", standalone: true })).toBe("iPhone (Home Screen app)");
    expect(deviceLabel({ platform: "desktop", standalone: false, userAgent: "Mozilla/5.0 (Macintosh) Chrome/131.0 Safari/537.36" })).toBe("Computer (Chrome)");
    expect(hasMobileDevice([{ platform: "desktop" }])).toBe(false);
  });

  it("notices phones that stopped confirming pushes", () => {
    const day = 86_400_000;
    const ok = { platform: "ios", createdAt: new Date(now.getTime() - 30 * day), lastSentAt: new Date(now.getTime() - day), lastDeliveredAt: new Date(now.getTime() - day) };
    expect(phoneConfirms(ok, now)).toBe(true);
    const quiet = { ...ok, lastDeliveredAt: new Date(now.getTime() - 20 * day) };
    expect(phoneConfirms(quiet, now)).toBe(false);
    expect(phonesQuiet([quiet], now)).toBe(true);
    expect(phonesQuiet([quiet, ok], now)).toBe(false);
    expect(phonesQuiet([], now)).toBe(false);
  });
});

describe("subscription policy", () => {
  it("decides who a subscribe writes for", () => {
    expect(decideSubscribeWrite({ sessionUserId: "a", existingUserId: null, oldRowUserId: null })).toEqual({ kind: "upsert", userId: "a", dropOld: false });
    expect(decideSubscribeWrite({ sessionUserId: "a", existingUserId: "b", oldRowUserId: null })).toEqual({ kind: "conflict" });
    expect(decideSubscribeWrite({ sessionUserId: "a", existingUserId: "a", oldRowUserId: "a" })).toEqual({ kind: "upsert", userId: "a", dropOld: false });
    expect(decideSubscribeWrite({ sessionUserId: "a", existingUserId: null, oldRowUserId: "b" })).toEqual({ kind: "upsert", userId: "a", dropOld: true });
  });

  it("meters a signed-out unsubscribe per address and per instance, in memory", () => {
    const counts = new Map<string, number>();
    const allow = (key: string, limit: number) => {
      const n = (counts.get(key) ?? 0) + 1;
      counts.set(key, n);
      return n <= limit;
    };
    // One address: its own allowance, then refused without spending the instance's.
    const one = Array.from({ length: ANON_FORGET_PER_IP + 3 }, () => forgetGate(null, "203.0.113.1", allow));
    expect(one.filter((g) => g === "anonymous")).toHaveLength(ANON_FORGET_PER_IP);
    expect(one.slice(ANON_FORGET_PER_IP).every((g) => g === "limited")).toBe(true);
    expect(counts.get("push-forget:anon")).toBe(ANON_FORGET_PER_IP);
    // Many addresses: the instance as a whole stops at its own cap.
    const many = Array.from({ length: ANON_FORGET_PER_INSTANCE }, (_, i) => forgetGate(null, `198.51.100.${i}`, allow));
    expect(many.filter((g) => g === "anonymous")).toHaveLength(ANON_FORGET_PER_INSTANCE - ANON_FORGET_PER_IP);
    expect(forgetGate(null, "192.0.2.9", allow)).toBe("limited");
    // A member is counted on their own, whatever the address and however full the anonymous budgets are.
    expect(forgetGate("user_a", "203.0.113.1", allow)).toBe("member");
    for (let i = 1; i < MEMBER_FORGET_LIMIT; i++) forgetGate("user_a", "203.0.113.1", allow);
    expect(forgetGate("user_a", "203.0.113.1", allow)).toBe("limited");
    expect(forgetGate("user_b", "203.0.113.1", allow)).toBe("member");
  });

  it("re-syncs missing, disabled and stale subscriptions", () => {
    const ep = "https://web.push.apple.com/QWERTYUIOPASDFGHJKL";
    expect(endpointHash(ep)).toHaveLength(12);
    expect(resyncDecision(ep, [], null, now.getTime())).toBe("missing");
    expect(resyncDecision(ep, [{ endpointHash: endpointHash(ep), disabledAt: "2026-12-01" }], now.getTime(), now.getTime())).toBe("disabled");
    expect(resyncDecision(ep, [{ endpointHash: endpointHash(ep), disabledAt: null }], now.getTime() - 2 * 86_400_000, now.getTime())).toBe("stale");
    expect(resyncDecision(ep, [{ endpointHash: endpointHash(ep), disabledAt: null }], now.getTime() - 1000, now.getTime())).toBe("fresh");
  });

  it("makes Topic headers Apple accepts and classifies failures", () => {
    expect(pushTopic("m1-abc")).toBe("m1-abc");
    expect(pushTopic("m1-ab").length % 4).not.toBe(1);
    const long = pushTopic("b".repeat(40));
    expect(long.length).toBeLessThanOrEqual(32);
    expect(pushTopic("b".repeat(40))).not.toBe(pushTopic(`${"b".repeat(39)}c`));
    expect(classifyPushFailure(410)).toBe("gone");
    expect(classifyPushFailure(503)).toBe("retryable");
    expect(classifyPushFailure(undefined)).toBe("retryable");
    expect(classifyPushFailure(403)).toBe("config");
  });
});

describe("receipts", () => {
  const key = "receipt-test-key";
  it("round-trips and rejects forgeries and old receipts", () => {
    const sent = now.getTime();
    const t = receiptToken("ps_abc", [1, 2, 3], sent, key);
    expect(readReceipt(t, key, sent + 5000)).toEqual({ subscriptionId: "ps_abc", ids: [1, 2, 3], sentAt: sent });
    expect(readReceipt(t, "other", sent)).toBeNull();
    expect(readReceipt(t.replace("ps_abc", "ps_xyz"), key, sent)).toBeNull();
    expect(readReceipt(t, key, sent + 25 * 3600_000)).toBeNull();
    expect(readReceipt(receiptToken("ps_abc", [], sent, key), key, sent)?.ids).toEqual([]);
  });
  it("trusts the phone's arrival time only within bounds", () => {
    const sent = now.getTime();
    expect(receivedAt(undefined, sent, sent + 1000)).toEqual({ at: sent + 1000, late: false });
    expect(receivedAt(sent + 1000, sent, sent + 60_000)).toEqual({ at: sent + 1000, late: true });
    expect(receivedAt(sent - 3600_000, sent, sent + 60_000)).toEqual({ at: sent + 60_000, late: false });
  });
});
