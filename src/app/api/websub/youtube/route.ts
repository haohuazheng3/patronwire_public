/**
 * WebSub callback for YouTube upload notifications. Never touches Neon: the tracked-channel list and the queue both
 * live in the object store (lib/intel/sources/youtube.ts drains ytq/ hourly).
 *  GET  — subscription verification: echo hub.challenge only for topics we track (and only while the YouTube
 *         module is enabled).
 *  POST — content distribution: read only the first channel id (a bounded indexOf), verify X-Hub-Signature with
 *         that channel's HMAC secret, and only then parse the entries and queue each (videoId, channelId) as
 *         ytq/<videoId>.json. Unsigned bodies are never parsed. Always 2xx for well-formed but unwanted pushes so
 *         the hub does not retry forever; 403 on a bad signature.
 */
import { NextResponse } from "next/server";
import { getJson, putRaw } from "@/lib/readmodel/store";
import {
  channelFromTopic,
  firstChannelId,
  hubSecret,
  parseNotification,
  verifyHubSignature,
  youtubeEnabled,
  YT_CHANNELS_KEY,
  YT_QUEUE_PREFIX,
  type YtChannelsFile,
  type YtQueueItem,
} from "@/lib/intel/sources/youtube";
import { env } from "@/lib/env";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_BODY = 256 * 1024;

async function tracked(): Promise<YtChannelsFile["channels"]> {
  const f = await getJson<YtChannelsFile>(YT_CHANNELS_KEY, { noCache: true });
  return f?.channels ?? {};
}

export async function GET(req: Request) {
  if (!youtubeEnabled()) return new NextResponse("disabled", { status: 404 });
  const u = new URL(req.url);
  const mode = u.searchParams.get("hub.mode");
  const topic = u.searchParams.get("hub.topic") ?? "";
  const challenge = u.searchParams.get("hub.challenge");
  if (!challenge || (mode !== "subscribe" && mode !== "unsubscribe")) return new NextResponse("bad request", { status: 400 });
  const channelId = channelFromTopic(topic);
  if (!channelId) return new NextResponse("unknown topic", { status: 404 });
  const channels = await tracked();
  const isTracked = channelId in channels;
  // Confirm subscriptions only for tracked channels, unsubscriptions only for untracked ones.
  if ((mode === "subscribe" && !isTracked) || (mode === "unsubscribe" && isTracked)) return new NextResponse("not tracked", { status: 404 });
  return new NextResponse(challenge, { status: 200, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
}

export async function POST(req: Request) {
  if (!youtubeEnabled() || !env.websubSecret()) return new NextResponse(null, { status: 202 });
  const len = Number(req.headers.get("content-length") ?? "0");
  if (len > MAX_BODY) return new NextResponse("too large", { status: 413 });
  const body = await req.text();
  if (body.length > MAX_BODY) return new NextResponse("too large", { status: 413 });
  // Verify before parsing: the only thing read from an unsigned body is the channel id that selects the secret.
  const channelId = firstChannelId(body);
  if (!channelId) return new NextResponse(null, { status: 202 }); // deletions and empty pings
  if (!verifyHubSignature(body, req.headers.get("x-hub-signature"), hubSecret(channelId))) return new NextResponse("bad signature", { status: 403 });
  const entries = parseNotification(body);
  if (!entries.length) return new NextResponse(null, { status: 202 });
  if (entries.some((e) => e.channelId !== channelId)) return new NextResponse("mixed channels", { status: 400 });
  const channels = await tracked();
  if (!(channelId in channels)) return new NextResponse(null, { status: 202 });
  const receivedAt = new Date().toISOString();
  await Promise.all(
    entries.map((e) => putRaw(`${YT_QUEUE_PREFIX}${e.videoId}.json`, JSON.stringify({ videoId: e.videoId, channelId: e.channelId, receivedAt } satisfies YtQueueItem), "application/json; charset=utf-8")),
  );
  return new NextResponse(null, { status: 204 });
}
