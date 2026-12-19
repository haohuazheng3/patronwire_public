/** WebSub callback: object store only, challenge echo for tracked topics, HMAC-verified queueing. */
import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mem = new Map<string, string>();
vi.mock("@/lib/readmodel/store", () => ({
  getJson: async (k: string) => (mem.has(k) ? JSON.parse(mem.get(k) as string) : null),
  putRaw: async (k: string, v: string) => void mem.set(k, v),
}));
vi.mock("@/lib/db", async () => ({
  db: () => {
    throw new Error("the WebSub callback must never touch the database");
  },
  schema: await import("@/lib/db/schema"),
}));

const CH = "UC_x5XG1OV2P6uZZ5FSM9Ttw";
const topic = `https://www.youtube.com/xml/feeds/videos.xml?channel_id=${CH}`;
const note = (videoId: string, channelId = CH) =>
  `<feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns="http://www.w3.org/2005/Atom"><entry><id>yt:video:${videoId}</id><yt:videoId>${videoId}</yt:videoId><yt:channelId>${channelId}</yt:channelId><title>t</title></entry></feed>`;

beforeEach(() => {
  mem.clear();
  vi.stubEnv("YOUTUBE_API_KEY", "test-only-key");
  vi.stubEnv("WEBSUB_SECRET", "test-only-secret");
  mem.set("yt/channels.json", JSON.stringify({ updatedAt: "2026-12-19T00:00:00Z", channels: { [CH]: { subscribedAt: "2026-12-19T00:00:00Z" } } }));
});
afterEach(() => vi.unstubAllEnvs());

describe("/api/websub/youtube", () => {
  it("echoes the challenge only for tracked topics", async () => {
    const { GET } = await import("@/app/api/websub/youtube/route");
    const ok = await GET(new Request(`https://patronwire.com/api/websub/youtube?hub.mode=subscribe&hub.topic=${encodeURIComponent(topic)}&hub.challenge=abc123`));
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe("abc123");
    const other = `https://www.youtube.com/xml/feeds/videos.xml?channel_id=UCzzzzzzzzzzzzzzzzzzzzzz`;
    const no = await GET(new Request(`https://patronwire.com/api/websub/youtube?hub.mode=subscribe&hub.topic=${encodeURIComponent(other)}&hub.challenge=abc123`));
    expect(no.status).toBe(404);
    const unsub = await GET(new Request(`https://patronwire.com/api/websub/youtube?hub.mode=unsubscribe&hub.topic=${encodeURIComponent(other)}&hub.challenge=zz`));
    expect(await unsub.text()).toBe("zz");
  });

  it("is off without a YouTube key", async () => {
    vi.stubEnv("YOUTUBE_API_KEY", "");
    const { GET } = await import("@/app/api/websub/youtube/route");
    const r = await GET(new Request(`https://patronwire.com/api/websub/youtube?hub.mode=subscribe&hub.topic=${encodeURIComponent(topic)}&hub.challenge=abc`));
    expect(r.status).toBe(404);
  });

  it("queues signed notifications and rejects bad signatures", async () => {
    const { POST } = await import("@/app/api/websub/youtube/route");
    const { hubSecret } = await import("@/lib/intel/sources/youtube");
    const body = note("dQw4w9WgXcQ");
    const sig = createHmac("sha1", hubSecret(CH)).update(body).digest("hex");
    const bad = await POST(new Request("https://patronwire.com/api/websub/youtube", { method: "POST", body, headers: { "x-hub-signature": "sha1=" + "0".repeat(40) } }));
    expect(bad.status).toBe(403);
    expect(mem.has("ytq/dQw4w9WgXcQ.json")).toBe(false);
    const good = await POST(new Request("https://patronwire.com/api/websub/youtube", { method: "POST", body, headers: { "x-hub-signature": `sha1=${sig}` } }));
    expect(good.status).toBe(204);
    expect(JSON.parse(mem.get("ytq/dQw4w9WgXcQ.json") as string)).toMatchObject({ videoId: "dQw4w9WgXcQ", channelId: CH });
  });

  it("verifies before parsing: an unsigned body is refused without parsing its entries", async () => {
    const { POST } = await import("@/app/api/websub/youtube/route");
    // Unclosed <entry> tags after a channel id: rejected on the signature, fast.
    const body = `<feed><yt:channelId>${CH}</yt:channelId>${"<entry>".repeat(30_000)}</feed>`;
    const t0 = performance.now();
    const r = await POST(new Request("https://patronwire.com/api/websub/youtube", { method: "POST", body, headers: { "x-hub-signature": "sha1=" + "0".repeat(40) } }));
    expect(r.status).toBe(403);
    expect(performance.now() - t0).toBeLessThan(1000);
    // No channel id at all (deletion notices, pings): accepted and ignored.
    const ping = await POST(new Request("https://patronwire.com/api/websub/youtube", { method: "POST", body: "<feed></feed>" }));
    expect(ping.status).toBe(202);
  });

  it("a signed notification for another channel than the one signed for is rejected", async () => {
    const { POST } = await import("@/app/api/websub/youtube/route");
    const { hubSecret } = await import("@/lib/intel/sources/youtube");
    const other = "UCzzzzzzzzzzzzzzzzzzzzzz";
    const body = note("dQw4w9WgXcQ").replace("</feed>", `<entry><yt:videoId>aaaaaaaaaaa</yt:videoId><yt:channelId>${other}</yt:channelId></entry></feed>`);
    const sig = createHmac("sha1", hubSecret(CH)).update(body).digest("hex");
    const r = await POST(new Request("https://patronwire.com/api/websub/youtube", { method: "POST", body, headers: { "x-hub-signature": `sha1=${sig}` } }));
    expect(r.status).toBe(400);
    expect(mem.has("ytq/aaaaaaaaaaa.json")).toBe(false);
  });
});
