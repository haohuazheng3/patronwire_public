import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:https";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDb, type DbCall, type FakeDb } from "./fakeDb";

/**
 * Webhook delivery: what a request may reach (sendWebhook), how the request itself behaves against a real TLS server
 * on this machine (httpsPost: pinned address, certificate check, no redirects, body not waited for, timeout), and the
 * alert engine's step (deliverRuleWebhooks: plan gate, rules in force, once per match and rule). Nothing leaves the
 * machine: the resolver and the transport are handed in, and the one real server listens on 127.0.0.1.
 */

const h = vi.hoisted(() => ({
  db: vi.fn(),
  recordError: vi.fn<(...a: unknown[]) => Promise<void>>(async () => {}),
}));

vi.mock("@/lib/db", async () => ({ db: h.db, hasDatabase: () => true, schema: await vi.importActual("@/lib/db/schema") }));
vi.mock("@/lib/errors", async () => ({ ...(await vi.importActual<typeof import("@/lib/errors")>("@/lib/errors")), recordError: h.recordError }));
vi.mock("@/lib/alerts/writeback", async () => {
  const actual = await vi.importActual<typeof import("@/lib/alerts/writeback")>("@/lib/alerts/writeback");
  return { ...actual, writeBack: (what: string, run: () => PromiseLike<unknown>, opts: import("@/lib/alerts/writeback").WriteBackOptions) => actual.writeBack(what, run, { ...opts, sleep: async () => {} }) };
});

import { deliverRuleWebhooks, httpsPost, sendWebhook, type ResolvedAddress, type WebhookDeps, type WebhookItem } from "@/lib/alerts/webhookSend";
import type { EventView } from "@/lib/alerts/types";

const SLACK = "https://hooks.slack.com/services/T000/B000/SECRETa1B2";
const PUBLIC: ResolvedAddress = { address: "34.117.59.81", family: 4 };
const body = { text: "hello" };

type Post = NonNullable<WebhookDeps["post"]>;
type Resolve = NonNullable<WebhookDeps["resolve"]>;

describe("sendWebhook", () => {
  const post = vi.fn<Post>(async () => 200);
  const resolve = vi.fn<Resolve>(async () => [PUBLIC]);
  const deps = { post, resolve };

  beforeEach(() => {
    post.mockReset();
    post.mockResolvedValue(200);
    resolve.mockReset();
    resolve.mockResolvedValue([PUBLIC]);
  });

  it("posts the JSON to the address that was checked", async () => {
    post.mockResolvedValue(204);
    const res = await sendWebhook(SLACK, body, deps);
    expect(res).toMatchObject({ ok: true, status: 204, error: null });
    expect(resolve).toHaveBeenCalledWith("hooks.slack.com");
    expect(post).toHaveBeenCalledTimes(1);
    const [url, address, sent, timeout] = post.mock.calls[0];
    expect(url.href).toBe(SLACK);
    expect(address).toEqual(PUBLIC);
    expect(JSON.parse(sent)).toEqual(body);
    expect(timeout).toBeGreaterThan(0);
    expect(timeout).toBeLessThanOrEqual(5_000);
  });

  it.each([
    "127.0.0.1", "10.1.2.3", "172.16.0.9", "192.168.0.10", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fe80::1", "fd00::5", "::ffff:127.0.0.1", "64:ff9b::a9fe:a9fe",
  ])("does not connect when the host resolves to %s", async (address) => {
    resolve.mockResolvedValue([{ address, family: address.includes(":") ? 6 : 4 }]);
    const res = await sendWebhook("https://rebind.example.com/hook", body, deps);
    expect(res).toMatchObject({ ok: false, status: null, error: "the host resolves to a private or reserved address" });
    expect(post).not.toHaveBeenCalled();
  });

  it("does not connect when any one of several addresses is private (a public first answer is not enough)", async () => {
    resolve.mockResolvedValue([PUBLIC, { address: "10.0.0.7", family: 4 }]);
    const res = await sendWebhook("https://mixed.example.com/hook", body, deps);
    expect(res.ok).toBe(false);
    expect(post).not.toHaveBeenCalled();
  });

  it("does not even resolve a URL that could not have been saved", async () => {
    for (const url of ["http://example.com/hook", "https://127.0.0.1/hook", "https://localhost/hook", "https://db.internal/hook", "https://u:p@example.com/hook", "https://example.com:8443/hook", "nonsense"]) {
      const res = await sendWebhook(url, body, deps);
      expect(res).toMatchObject({ ok: false, error: "the webhook URL is not allowed" });
    }
    expect(resolve).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });

  it("a redirect is a failed delivery: its status is reported and nothing follows it", async () => {
    post.mockResolvedValue(302);
    const res = await sendWebhook(SLACK, body, deps);
    expect(res).toMatchObject({ ok: false, status: 302, error: "HTTP 302 (redirects are not followed)" });
    expect(post).toHaveBeenCalledTimes(1);
  });

  it.each([400, 404, 410, 429, 500, 503])("HTTP %i is a failure with that status", async (status) => {
    post.mockResolvedValue(status);
    expect(await sendWebhook(SLACK, body, deps)).toMatchObject({ ok: false, status, error: `HTTP ${status}` });
  });

  it("names what went wrong without ever repeating the URL", async () => {
    const cases: [unknown, string][] = [
      [Object.assign(new Error(`getaddrinfo ENOTFOUND for ${SLACK}`), { code: "ENOTFOUND" }), "the host name does not resolve"],
      [Object.assign(new Error(`connect ECONNREFUSED ${SLACK}`), { code: "ECONNREFUSED" }), "connection refused"],
      [Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }), "connection closed by the host"],
      [Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }), "no answer within 5 seconds"],
      [Object.assign(new Error("Hostname/IP does not match certificate's altnames"), { code: "ERR_TLS_CERT_ALTNAME_INVALID" }), "the host's TLS certificate was not accepted"],
      [Object.assign(new Error("self-signed certificate"), { code: "DEPTH_ZERO_SELF_SIGNED_CERT" }), "the host's TLS certificate was not accepted"],
      [new Error(`something odd about ${SLACK}`), "could not connect"],
      ["a string", "could not connect"],
    ];
    for (const [thrown, error] of cases) {
      post.mockRejectedValueOnce(thrown);
      const res = await sendWebhook(SLACK, body, deps);
      expect(res).toMatchObject({ ok: false, status: null, error });
      expect(JSON.stringify(res)).not.toContain("SECRET");
    }
  });

  it("a name that does not resolve, or resolves to nothing, is a failure and not a throw", async () => {
    resolve.mockRejectedValueOnce(Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" }));
    expect(await sendWebhook(SLACK, body, deps)).toMatchObject({ ok: false, error: "the host name does not resolve" });
    resolve.mockResolvedValueOnce([]);
    expect(await sendWebhook(SLACK, body, deps)).toMatchObject({ ok: false, error: "the host name does not resolve" });
    expect(post).not.toHaveBeenCalled();
  });

  it("a lookup that never answers is given up after five seconds", async () => {
    vi.useFakeTimers();
    try {
      resolve.mockImplementation(() => new Promise(() => {}));
      const pending = sendWebhook(SLACK, body, deps);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await pending).toMatchObject({ ok: false, error: "no answer within 5 seconds" });
      expect(post).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

/* ------------------------------------------------------------------ the request itself, against a local TLS server */

const HOST = "hooks.pinned.example";
let tlsDir: string | null = null;
let cert = "";
let key = "";
try {
  tlsDir = mkdtempSync(join(tmpdir(), "pw-webhook-"));
  execFileSync("openssl", [
    "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", `/CN=${HOST}`, "-addext", `subjectAltName=DNS:${HOST}`,
    "-keyout", join(tlsDir, "key.pem"), "-out", join(tlsDir, "cert.pem"),
  ], { stdio: "ignore" });
  cert = readFileSync(join(tlsDir, "cert.pem"), "utf8");
  key = readFileSync(join(tlsDir, "key.pem"), "utf8");
} catch {
  cert = "";
}

// Without openssl on the machine there is no certificate to serve: these are skipped, not faked.
describe.skipIf(!cert)("httpsPost against a TLS server on 127.0.0.1", () => {
  const LOCAL: ResolvedAddress = { address: "127.0.0.1", family: 4 };
  let server: Server;
  let port = 0;
  let seen: { method?: string; url?: string; host?: string; type?: string; body: string }[] = [];
  let respond: (req: IncomingMessage, res: ServerResponse) => void = (_req, res) => res.writeHead(200).end("ok");

  beforeAll(async () => {
    server = createServer({ cert, key }, (req, res) => {
      let data = "";
      req.on("data", (c: Buffer) => (data += c.toString("utf8")));
      req.on("end", () => {
        seen.push({ method: req.method, url: req.url, host: req.headers.host, type: req.headers["content-type"], body: data });
        respond(req, res);
      });
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    if (tlsDir) rmSync(tlsDir, { recursive: true, force: true });
  });
  beforeEach(() => {
    seen = [];
    respond = (_req, res) => res.writeHead(200).end("ok");
  });

  const tls = () => ({ port, ca: cert });

  it("connects to the address it was given, not to what the name resolves to, and sends the JSON", async () => {
    // hooks.pinned.example resolves nowhere: the request can only arrive if the connection went to the pinned address.
    const status = await httpsPost(new URL(`https://${HOST}/in/abc?x=1`), LOCAL, JSON.stringify({ text: "hi" }), 5_000, tls());
    expect(status).toBe(200);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ method: "POST", url: "/in/abc?x=1", host: `${HOST}:${port}`, type: "application/json", body: '{"text":"hi"}' });
  });

  it("checks the certificate against the host name in the URL", async () => {
    const err = await httpsPost(new URL("https://other.example/in"), LOCAL, "{}", 5_000, tls()).catch((e: unknown) => e);
    expect((err as { code?: string }).code).toBe("ERR_TLS_CERT_ALTNAME_INVALID");
    expect(seen).toHaveLength(0);
  });

  it("refuses a certificate no trusted authority signed", async () => {
    const err = await httpsPost(new URL(`https://${HOST}/in`), LOCAL, "{}", 5_000, { port }).catch((e: unknown) => e);
    expect(String((err as { code?: string }).code)).toMatch(/SELF_SIGNED|CERT|UNABLE_TO_VERIFY/);
    expect(seen).toHaveLength(0);
  });

  it("does not follow a redirect: the 302 is the answer and the target is never requested", async () => {
    respond = (req, res) => {
      if (req.url === "/moved") res.writeHead(302, { location: `https://${HOST}:${port}/internal` }).end();
      else res.writeHead(200).end("should never be asked");
    };
    const status = await httpsPost(new URL(`https://${HOST}/moved`), LOCAL, "{}", 5_000, tls());
    expect(status).toBe(302);
    await new Promise((r) => setTimeout(r, 100));
    expect(seen.map((s) => s.url)).toEqual(["/moved"]);
  });

  it("answers with the status at once and does not wait for, or keep reading, an endless body", async () => {
    let written = 0;
    let closed = false;
    respond = (_req, res) => {
      res.writeHead(200, { "content-type": "application/octet-stream" });
      const chunk = Buffer.alloc(64 * 1024, 0x61);
      const pump = () => {
        if (closed) return;
        written += chunk.length;
        if (res.write(chunk)) setImmediate(pump);
        else res.once("drain", pump);
      };
      res.on("close", () => (closed = true));
      pump();
    };
    const started = Date.now();
    const status = await httpsPost(new URL(`https://${HOST}/big`), LOCAL, "{}", 5_000, tls());
    expect(status).toBe(200);
    expect(Date.now() - started).toBeLessThan(2_000);
    // The connection is dropped once a few kilobytes have arrived, so the server stops being able to write.
    await vi.waitFor(() => expect(closed).toBe(true), { timeout: 3_000 });
    expect(written).toBeLessThan(64 * 1024 * 1024);
  });

  it("gives up when the server accepts the request and never answers", async () => {
    respond = () => {};
    const started = Date.now();
    const err = await httpsPost(new URL(`https://${HOST}/slow`), LOCAL, "{}", 300, tls()).catch((e: unknown) => e);
    expect(["TimeoutError", "AbortError"]).toContain((err as { name?: string }).name);
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("through sendWebhook a silent server reads as “no answer”, and a served 404 as HTTP 404", async () => {
    // The resolver answers with a public address (the check passes); the transport is pointed at the local server.
    const deps: WebhookDeps = { resolve: async () => [PUBLIC], post: (url, _address, sent) => httpsPost(new URL(`https://${HOST}${url.pathname}`), LOCAL, sent, 300, tls()) };
    respond = () => {};
    expect(await sendWebhook(SLACK, body, deps)).toMatchObject({ ok: false, status: null, error: "no answer within 5 seconds" });
    respond = (_req, res) => res.writeHead(404).end("no such hook");
    expect(await sendWebhook(SLACK, body, deps)).toMatchObject({ ok: false, status: 404, error: "HTTP 404" });
    respond = (_req, res) => res.writeHead(200).end("ok");
    expect(await sendWebhook(SLACK, body, deps)).toMatchObject({ ok: true, status: 200 });
  });
});

/* ------------------------------------------------------------------ the alert engine's step */

describe("deliverRuleWebhooks", () => {
  const now = new Date("2026-12-20T15:07:00Z");
  const view = (id: number): EventView => ({
    id, kind: "sponsorship", kindName: "New sponsorship", title: `Brand ${id} sponsored a show`, occurredAt: now.toISOString(), confidence: 0.9, inferred: false,
    platform: "podcast", audienceBand: null, categories: [], payoutUsd: null, payModel: null, brand: { id, slug: `brand-${id}`, name: `Brand ${id}`, domain: `brand${id}.com` },
    creator: null, evidence: null, evidenceUrl: `https://feeds.example.com/${id}`, program: null,
  });
  const item = (matchId: number, ruleIds: string[] = ["rl_1"]): WebhookItem => ({ matchId, ruleIds, event: view(matchId) });
  const rule = (id: string, over: Record<string, unknown> = {}) => ({ id, name: `Rule ${id}`, channels: ["push", "email", "webhook"], webhookUrl: SLACK, paused: false, createdAt: new Date("2026-12-01T00:00:00Z"), ...over });

  let fake: FakeDb;
  let rules: ReturnType<typeof rule>[] = [];
  let alreadySent: { matchId: number; providerId: string }[] = [];
  let fail: (c: DbCall) => boolean = () => false;
  const post = vi.fn<Post>(async () => 200);
  const deps: WebhookDeps = { post, resolve: async () => [PUBLIC] };
  const run = (items: WebhookItem[], plan: "free" | "scout" | "pro" | "studio" = "studio", deadline = Date.now() + 60_000) =>
    deliverRuleWebhooks({ userId: "user_a", plan, items, now, deadline, deps });
  const rows = () => fake.of("insert", "notifications").flatMap((c) => c.values as { matchId: number; channel: string; status: string; providerId: string; error: string | null }[]);
  const sentBody = (call = 0) => JSON.parse(post.mock.calls[call][2]) as { text: string };

  beforeEach(() => {
    rules = [rule("rl_1")];
    alreadySent = [];
    fail = () => false;
    fake = fakeDb((c) => {
      if (fail(c)) throw new Error("db down");
      if (c.op === "select" && c.table === "alert_rules") return rules;
      if (c.op === "select" && c.table === "notifications") return alreadySent;
      return [];
    });
    h.db.mockReset();
    h.db.mockImplementation(() => fake.db);
    h.recordError.mockClear();
    post.mockReset();
    post.mockResolvedValue(200);
  });

  it.each(["free", "scout", "pro"] as const)("%s: nothing is posted and nothing is even read", async (plan) => {
    expect(await run([item(1)], plan)).toEqual({ posted: 0, failed: 0 });
    expect(post).not.toHaveBeenCalled();
    expect(h.db).not.toHaveBeenCalled();
  });

  it("Studio: one message per rule carrying its matches, and a 'sent' row per match", async () => {
    expect(await run([item(1), item(2)])).toEqual({ posted: 1, failed: 0 });
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0][0].href).toBe(SLACK);
    const text = sentBody().text;
    expect(text).toContain("2 new matches for “Rule rl_1”");
    expect(text).toContain("Brand 1");
    expect(text).toContain("Brand 2");
    expect(rows()).toEqual([
      expect.objectContaining({ userId: "user_a", matchId: 1, channel: "webhook", status: "sent", providerId: "rule:rl_1", error: null }),
      expect.objectContaining({ userId: "user_a", matchId: 2, channel: "webhook", status: "sent", providerId: "rule:rl_1", error: null }),
    ]);
  });

  it("a match already posted for a rule is not posted again (an instant alert that later rides the digest)", async () => {
    alreadySent = [{ matchId: 1, providerId: "rule:rl_1" }];
    expect(await run([item(1), item(2)])).toEqual({ posted: 1, failed: 0 });
    const text = sentBody().text;
    expect(text).toContain("Brand 2");
    expect(text).not.toContain("Brand 1");
    expect(rows().map((r) => r.matchId)).toEqual([2]);
    // The lookup is scoped to this member's 'sent' webhook rows for exactly these matches.
    const [lookup] = fake.of("select", "notifications");
    expect(lookup.where?.params).toEqual(expect.arrayContaining(["user_a", "webhook", "sent", 1, 2]));
  });

  it("everything already posted: no request and no row", async () => {
    alreadySent = [{ matchId: 1, providerId: "rule:rl_1" }, { matchId: 2, providerId: "rule:rl_1" }];
    expect(await run([item(1), item(2)])).toEqual({ posted: 0, failed: 0 });
    expect(post).not.toHaveBeenCalled();
    expect(rows()).toEqual([]);
  });

  it("a row for another rule's webhook does not count for this one", async () => {
    alreadySent = [{ matchId: 1, providerId: "rule:rl_other" }];
    await run([item(1)]);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["paused", { paused: true }],
    ["without the webhook channel", { channels: ["push", "email"] }],
    ["without a URL", { webhookUrl: null }],
  ])("a rule that is %s gets nothing", async (_name, over) => {
    rules = [rule("rl_1", over)];
    expect(await run([item(1)])).toEqual({ posted: 0, failed: 0 });
    expect(post).not.toHaveBeenCalled();
    expect(rows()).toEqual([]);
  });

  it("a rule the match did not come from gets nothing, and a match found only through a follow has no webhook", async () => {
    rules = [rule("rl_1"), rule("rl_2", { webhookUrl: "https://example.com/other" })];
    await run([item(1, ["rl_1"]), item(2, [])]);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0][0].href).toBe(SLACK);
    expect(rows().map((r) => [r.matchId, r.providerId])).toEqual([[1, "rule:rl_1"]]);
  });

  it("a rule past the plan's rule limit is not in force and gets nothing", async () => {
    // Studio keeps the 50 oldest rules in force.
    const older = Array.from({ length: 50 }, (_, i) => rule(`rl_old_${i}`, { channels: ["push", "email"], webhookUrl: null, createdAt: new Date(Date.UTC(2026, 0, 1 + i)) }));
    rules = [...older, rule("rl_1")];
    expect(await run([item(1)])).toEqual({ posted: 0, failed: 0 });
    expect(post).not.toHaveBeenCalled();
  });

  it("two rules: each gets its own message; two rules on one URL do not post the same match twice", async () => {
    rules = [rule("rl_1"), rule("rl_2", { webhookUrl: "https://example.com/hook" })];
    expect(await run([item(1, ["rl_1", "rl_2"])])).toEqual({ posted: 2, failed: 0 });
    expect(post.mock.calls.map((c) => c[0].href)).toEqual([SLACK, "https://example.com/hook"]);

    post.mockClear();
    fake.reset();
    rules = [rule("rl_1"), rule("rl_2")];
    expect(await run([item(1, ["rl_1", "rl_2"]), item(2, ["rl_2"])])).toEqual({ posted: 2, failed: 0 });
    expect(post).toHaveBeenCalledTimes(2);
    expect(sentBody(0).text).toContain("Brand 1");
    expect(sentBody(1).text).toContain("Brand 2");
    expect(sentBody(1).text).not.toContain("Brand 1");
  });

  it("two rules on one URL: what was posted for one of them earlier is not posted again for the other", async () => {
    rules = [rule("rl_1"), rule("rl_2")];
    alreadySent = [{ matchId: 1, providerId: "rule:rl_1" }];
    expect(await run([item(1, ["rl_1", "rl_2"])])).toEqual({ posted: 0, failed: 0 });
    expect(post).not.toHaveBeenCalled();
    // On a different URL the second rule has not been served yet.
    rules = [rule("rl_1"), rule("rl_2", { webhookUrl: "https://example.com/hook" })];
    expect(await run([item(1, ["rl_1", "rl_2"])])).toEqual({ posted: 1, failed: 0 });
    expect(post.mock.calls[0][0].href).toBe("https://example.com/hook");
  });

  it("a refusal is recorded on the matches and stops nothing", async () => {
    post.mockResolvedValue(410);
    expect(await run([item(1)])).toEqual({ posted: 0, failed: 1 });
    expect(rows()).toEqual([expect.objectContaining({ matchId: 1, channel: "webhook", status: "failed", providerId: "rule:rl_1", error: "HTTP 410" })]);
    expect(h.recordError).not.toHaveBeenCalled();
  });

  it("a transport that throws is a failed delivery, never a throw", async () => {
    post.mockRejectedValue(Object.assign(new Error("boom"), { code: "ECONNRESET" }));
    await expect(run([item(1)])).resolves.toEqual({ posted: 0, failed: 1 });
    expect(rows()[0]).toMatchObject({ status: "failed", error: "connection closed by the host" });
  });

  it("past the deadline nothing is requested; the matches are recorded as skipped", async () => {
    expect(await run([item(1)], "studio", Date.now() - 1)).toEqual({ posted: 0, failed: 1 });
    expect(post).not.toHaveBeenCalled();
    expect(rows()).toEqual([expect.objectContaining({ matchId: 1, status: "skipped", error: "skipped: the alert run was out of time" })]);
  });

  it("a saved URL that is no longer allowed is not requested", async () => {
    rules = [rule("rl_1", { webhookUrl: "https://127.0.0.1/hook" })];
    expect(await run([item(1)])).toEqual({ posted: 0, failed: 1 });
    expect(post).not.toHaveBeenCalled();
    expect(rows()[0]).toMatchObject({ status: "failed", error: "the webhook URL is not allowed" });
  });

  it("more matches than a message spells out: twenty shown, the rest counted, a row for every one", async () => {
    const items = Array.from({ length: 23 }, (_, i) => item(i + 1));
    await run(items);
    const text = sentBody().text;
    expect(text).toContain("23 new matches");
    expect(text).toContain("…and 3 more");
    expect(rows()).toHaveLength(23);
  });

  it("a database that cannot be read is filed and does not throw", async () => {
    fail = (c) => c.op === "select" && c.table === "alert_rules";
    await expect(run([item(1)])).resolves.toEqual({ posted: 0, failed: 0 });
    expect(post).not.toHaveBeenCalled();
    expect(String(h.recordError.mock.calls[0][1])).toContain("webhook delivery failed");
  });

  it("a delivery whose record cannot be saved is filed, and still counts as posted", async () => {
    fail = (c) => c.op === "insert" && c.table === "notifications";
    await expect(run([item(1)])).resolves.toEqual({ posted: 1, failed: 0 });
    expect(h.recordError.mock.calls.some((c) => String(c[1]).includes("webhook delivery not recorded"))).toBe(true);
  });
});
