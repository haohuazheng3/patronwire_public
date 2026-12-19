/**
 * YouTube — OFF unless YOUTUBE_API_KEY is set. Official surfaces only (YouTube API Services policies): WebSub push
 * for new uploads and the Data API v3 (videos.list / channels.list). Never pages, never the RSS feed, never
 * captions; no SponsorBlock, TikHub or YouNiverse.
 *
 *  - WebSub: the daily stage writes the tracked channel list to the object store (yt/channels.json, read by the
 *    callback route without touching Neon) and (re)subscribes each channel at the Google hub with a per-channel
 *    hub.secret = HMAC-SHA256(WEBSUB_SECRET, channelId); leases are renewed every 5 days.
 *  - The callback (/api/websub/youtube) only verifies the signature (before parsing anything but the channel id)
 *    and queues ytq/<videoId>.json.
 *  - Hourly drain: videos.list (snippet, contentDetails, paidProductPlacementDetails; 50 ids per call; a missing
 *    field means "unknown"), detection on title + description, rows written with source youtube_api and
 *    refreshedAt; queue objects deleted.
 *  - Daily refresh: anything from the API older than 25 days is re-read (videos.list / channels.list), oldest first.
 *    A video that is gone, or whose description no longer carries a sponsor, has its rows marked source_gone; a
 *    sponsor missing from a re-read description is retracted the same way.
 *  - Daily expiry (runs with or without a key): API text not refreshed within 30 days is removed — sponsorship
 *    evidence, links and codes cleared and the rows hidden; content item titles reset to the video id.
 * The youtube_api sources row is the kill switch: switched off (or missing), nothing is read from the API.
 * YouTube rows stay out of public snapshots and cross-creator facts until YT_DERIVED_PUBLIC=1.
 */
import { createHmac } from "node:crypto";
import { and, asc, eq, inArray, lt, or, isNull, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { env } from "@/lib/env";
import { deleteKey, getJson, listKeys, putJson } from "@/lib/readmodel/store";
import { detect } from "../detect";
import { isBackfill } from "../events";
import { slugHints, sourceEnabled } from "../feedPoll";
import type { Fetcher } from "../fetcher";
import { markSourceGone, storeDetections, type ItemDetection } from "../pipeline";
import { resolveLinks, type ResolveBudget } from "../resolve";
import { bump, timeLeft, type StageContext } from "../runs";
import { audienceBand } from "../taxonomy";
import { sha1 } from "../text";

const API = "https://www.googleapis.com/youtube/v3";
const HUB = "https://pubsubhubbub.appspot.com/subscribe";
export const YT_CHANNELS_KEY = "yt/channels.json";
export const YT_QUEUE_PREFIX = "ytq/";
const DAY = 86_400_000;
const LEASE_SECONDS = 10 * 86_400;
const RENEW_AFTER_MS = 5 * DAY;
const REFRESH_AFTER_MS = 25 * DAY;
/** API Services policy: API data older than this without a refresh is deleted. */
export const YT_MAX_AGE_DAYS = 30;
const EXPIRE_BATCH = 5000;

export interface YtChannelsFile {
  updatedAt: string;
  channels: Record<string, { subscribedAt: string | null }>;
}

export interface YtQueueItem {
  videoId: string;
  channelId: string;
  receivedAt: string;
}

export function youtubeEnabled(): boolean {
  return env.youtubeKey().length > 0;
}

export function topicFor(channelId: string): string {
  return `https://www.youtube.com/xml/feeds/videos.xml?channel_id=${channelId}`;
}

export function channelFromTopic(topic: string): string | null {
  try {
    const u = new URL(topic);
    if (u.hostname !== "www.youtube.com" || u.pathname !== "/xml/feeds/videos.xml") return null;
    const id = u.searchParams.get("channel_id");
    return id && /^UC[\w-]{22}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

/** Per-channel WebSub secret: HMAC-SHA256(WEBSUB_SECRET, channelId), hex. */
export function hubSecret(channelId: string, secret = env.websubSecret()): string {
  return createHmac("sha256", secret).update(channelId).digest("hex");
}

/** X-Hub-Signature check ("sha1=<hex>" per WebSub 0.4; sha256 accepted too). Constant-time compare. */
export function verifyHubSignature(body: string, header: string | null, channelSecret: string): boolean {
  if (!header) return false;
  const m = /^(sha1|sha256|sha384|sha512)=([0-9a-f]+)$/i.exec(header.trim());
  if (!m) return false;
  const expected = createHmac(m[1].toLowerCase(), channelSecret).update(body).digest("hex");
  const got = m[2].toLowerCase();
  if (expected.length !== got.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ got.charCodeAt(i);
  return diff === 0;
}

/** Text of the first `<tag>…</tag>` in `s` when it matches `re` exactly (indexOf only: linear on any input). */
function tagValue(s: string, tag: string, re: RegExp): string | null {
  const open = `<${tag}>`;
  const a = s.indexOf(open);
  if (a < 0) return null;
  const from = a + open.length;
  const b = s.indexOf(`</${tag}>`, from);
  if (b < 0 || b - from > 64) return null;
  const v = s.slice(from, b);
  return re.test(v) ? v : null;
}

const VIDEO_ID = /^[\w-]{11}$/;
const CHANNEL_ID = /^UC[\w-]{22}$/;

/** The first channel id in a notification: picks the HMAC secret before anything else is parsed. */
export function firstChannelId(xml: string): string | null {
  return tagValue(xml, "yt:channelId", CHANNEL_ID);
}

/** Parse a WebSub Atom notification: (videoId, channelId) pairs; deleted-entry notices are ignored. Linear time. */
export function parseNotification(xml: string): { videoId: string; channelId: string }[] {
  const out: { videoId: string; channelId: string }[] = [];
  let pos = 0;
  for (;;) {
    const a = xml.indexOf("<entry>", pos);
    if (a < 0) break;
    const b = xml.indexOf("</entry>", a + 7);
    if (b < 0) break;
    const entry = xml.slice(a + 7, b);
    const v = tagValue(entry, "yt:videoId", VIDEO_ID);
    const c = tagValue(entry, "yt:channelId", CHANNEL_ID);
    if (v && c) out.push({ videoId: v, channelId: c });
    pos = b + 8;
  }
  return out;
}

async function api<T>(path: string, params: Record<string, string>): Promise<T | null> {
  const key = env.youtubeKey();
  if (!key) return null;
  const qs = new URLSearchParams({ ...params, key });
  const res = await fetch(`${API}/${path}?${qs.toString()}`, { headers: { accept: "application/json" }, cache: "no-store", signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`YouTube API ${path}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

interface VideoResource {
  id: string;
  snippet?: { channelId: string; title: string; description: string; publishedAt: string };
  paidProductPlacementDetails?: { hasPaidProductPlacement?: boolean };
}

async function videosList(ids: string[]): Promise<VideoResource[]> {
  const j = await api<{ items?: VideoResource[] }>("videos", { part: "snippet,contentDetails,paidProductPlacementDetails", id: ids.join(","), maxResults: "50" });
  return j?.items ?? [];
}

type YtCreator = typeof schema.creators.$inferSelect;

/**
 * Detect and store sponsors for API video resources. Returns the video ids that still carry at least one stored
 * sponsor; a re-read description is the whole source, so sponsors no longer in it are retracted.
 */
async function detectVideos(videos: VideoResource[], creators: Map<string, YtCreator>, f: Fetcher, budget: ResolveBudget, stats: Record<string, number>): Promise<Set<string>> {
  const stored = new Set<string>();
  const byChannel = new Map<string, VideoResource[]>();
  for (const v of videos) if (v.snippet && creators.has(v.snippet.channelId)) byChannel.set(v.snippet.channelId, [...(byChannel.get(v.snippet.channelId) ?? []), v]);
  const now = new Date();
  for (const [channelId, list] of byChannel) {
    const c = creators.get(channelId) as YtCreator;
    const ctx = { ownDomains: [], slugHints: slugHints(c) };
    const first = list.map((v) => ({ v, r: detect({ platform: "youtube", title: v.snippet?.title, body: v.snippet?.description ?? "", creator: ctx }) }));
    const urls = first.flatMap((x) => x.r.candidates.filter((cd) => cd.needsResolve && cd.rawUrl).map((cd) => cd.rawUrl as string));
    const { resolved } = urls.length ? await resolveLinks(urls, f, budget) : { resolved: new Map<string, string>() };
    const dets: ItemDetection[] = [];
    for (const { v, r: r0 } of first) {
      const r = r0.candidates.some((cd) => cd.needsResolve) ? detect({ platform: "youtube", title: v.snippet?.title, body: v.snippet?.description ?? "", creator: ctx, resolved }) : r0;
      const paid = v.paidProductPlacementDetails?.hasPaidProductPlacement;
      const candidates = r.candidates
        .filter((cd) => !cd.needsResolve && cd.confidence >= 35)
        // The creator's own paid-placement declaration corroborates a sponsor found in the description.
        .map((cd) => (paid === true && cd.disclosed ? { ...cd, signals: [...cd.signals, "flag"].sort(), confidence: Math.min(100, cd.confidence + 10) } : cd));
      if (!candidates.length) continue;
      const publishedAt = v.snippet?.publishedAt ? new Date(v.snippet.publishedAt) : null;
      dets.push({
        item: { externalId: v.id, title: v.snippet?.title ?? v.id, url: `https://www.youtube.com/watch?v=${v.id}`, publishedAt, descHash: sha1(v.snippet?.description ?? "").slice(0, 16), paidPlacement: paid === undefined ? null : paid, refreshedAt: now },
        candidates,
        backfill: isBackfill(publishedAt, now, c.createdAt),
      });
    }
    if (dets.length) {
      const res = await storeDetections({ id: c.id, platform: "youtube", title: c.title, categories: c.categories, audienceBand: c.audienceBand, createdAt: c.createdAt, source: "youtube_api", replaceItemRows: true }, dets, f);
      bump(stats, "sponsorships", res.sponsorships);
      bump(stats, "events", res.events);
      bump(stats, "retracted", res.retracted);
      for (const id of res.itemExternalIds) stored.add(id);
    }
  }
  return stored;
}

/**
 * The 30-day rule, independent of the key: API-derived text not refreshed within YT_MAX_AGE_DAYS is removed
 * (evidence, links and codes cleared, rows hidden as source_gone; content titles reset to the video id). Bounded
 * per run; already-expired rows are not touched again.
 */
export async function expireYoutubeData(): Promise<{ sponsorships: number; items: number }> {
  const old = sql`coalesce(ci.refreshed_at, ci.created_at) < now() - make_interval(days => ${YT_MAX_AGE_DAYS}::int)`;
  const sp = await db().execute(sql`
    update sponsorships s set evidence = null, link_url = null, promo_code = null, status = 'source_gone', hidden = true
    where s.id in (
      select s2.id from sponsorships s2 join content_items ci on ci.id = s2.content_item_id
      where s2.platform = 'youtube' and ${old}
        and (s2.evidence is not null or s2.link_url is not null or s2.promo_code is not null or s2.status = 'active' or not s2.hidden)
      limit ${EXPIRE_BATCH}
    )`);
  const it = await db().execute(sql`
    update content_items c set title = c.external_id, desc_hash = null
    where c.id in (
      select ci.id from content_items ci
      where ci.platform = 'youtube' and ${old} and (ci.title <> ci.external_id or ci.desc_hash is not null)
      limit ${EXPIRE_BATCH}
    )`);
  const count = (r: unknown) => Number((r as { rowCount?: number | null }).rowCount ?? 0);
  return { sponsorships: count(sp), items: count(it) };
}

/** Hourly: drain the WebSub queue. */
export async function drainYoutubeQueue(ctx: StageContext, f: Fetcher, budget: ResolveBudget): Promise<void> {
  if (!youtubeEnabled()) {
    ctx.stats.off = 1;
    return;
  }
  if (!(await sourceEnabled("youtube_api"))) {
    ctx.stats.disabled = 1;
    return;
  }
  const keys = (await listKeys(YT_QUEUE_PREFIX)).slice(0, 500);
  ctx.stats.queued = keys.length;
  if (!keys.length) return;
  const items = (await Promise.all(keys.map((k) => getJson<YtQueueItem>(k, { noCache: true })))).filter((x): x is YtQueueItem => !!x);
  const channelIds = [...new Set(items.map((i) => i.channelId))];
  const creators = await db()
    .select()
    .from(schema.creators)
    .where(and(eq(schema.creators.platform, "youtube"), inArray(schema.creators.externalId, channelIds), eq(schema.creators.tracked, true), eq(schema.creators.hidden, false)));
  const byChannel = new Map(creators.map((c) => [c.externalId, c]));
  const ids = [...new Set(items.filter((i) => byChannel.has(i.channelId)).map((i) => i.videoId))];
  for (let i = 0; i < ids.length; i += 50) {
    if (timeLeft(ctx) < 20_000) break;
    const chunk = ids.slice(i, i + 50);
    const videos = await videosList(chunk);
    bump(ctx.stats, "videos", videos.length);
    await detectVideos(videos, byChannel, f, budget, ctx.stats);
    await Promise.all(chunk.map((id) => deleteKey(`${YT_QUEUE_PREFIX}${id}.json`)));
  }
  // Notifications for channels we no longer track: drop.
  const stale = items.filter((i) => !byChannel.has(i.channelId)).map((i) => `${YT_QUEUE_PREFIX}${i.videoId}.json`);
  await Promise.all(stale.map((k) => deleteKey(k)));
}

/** Daily: 30-day expiry (always), then the refresh of API-derived data + WebSub (re)subscription (key + source on). */
export async function refreshYoutube(ctx: StageContext, f: Fetcher, budget: ResolveBudget): Promise<void> {
  const expired = await expireYoutubeData();
  ctx.stats.expiredSponsorships = expired.sponsorships;
  ctx.stats.expiredItems = expired.items;
  if (!youtubeEnabled()) {
    ctx.stats.off = 1;
    return;
  }
  if (!(await sourceEnabled("youtube_api"))) {
    ctx.stats.disabled = 1;
    return;
  }
  const cutoff = new Date(Date.now() - REFRESH_AFTER_MS);
  // Videos, never-refreshed and oldest first (a fixed subset must not starve the rest).
  const stale = await db()
    .select({ id: schema.contentItems.id, creatorId: schema.contentItems.creatorId, externalId: schema.contentItems.externalId })
    .from(schema.contentItems)
    .where(and(eq(schema.contentItems.platform, "youtube"), or(isNull(schema.contentItems.refreshedAt), lt(schema.contentItems.refreshedAt, cutoff))))
    .orderBy(sql`${schema.contentItems.refreshedAt} asc nulls first`, asc(schema.contentItems.id))
    .limit(2000);
  const creators = await db().select().from(schema.creators).where(and(eq(schema.creators.platform, "youtube")));
  const byChannel = new Map(creators.map((c) => [c.externalId, c]));
  const byId = new Map(creators.map((c) => [c.id, c]));
  for (let i = 0; i < stale.length; i += 50) {
    if (timeLeft(ctx) < 30_000) break;
    const chunk = stale.slice(i, i + 50);
    const videos = await videosList(chunk.map((x) => x.externalId));
    const present = new Set(videos.map((v) => v.id));
    const gone = chunk.filter((x) => !present.has(x.externalId));
    for (const g of gone) bump(ctx.stats, "gone", await markSourceGone(g.creatorId, [g.externalId], { clearText: true }));
    // Rewrites rows (and retracts sponsors no longer in the description) for present videos.
    const stillSponsored = await detectVideos(videos, byChannel, f, budget, ctx.stats);
    // Present, but no sponsor detected any more (or the channel is no longer known): the old rows go.
    const unsponsored = chunk.filter((x) => present.has(x.externalId) && !stillSponsored.has(x.externalId));
    for (const u of unsponsored) bump(ctx.stats, "noLongerSponsored", await markSourceGone(u.creatorId, [u.externalId], { clearText: true }));
    // Every item of the chunk was looked at now; items that no longer carry a sponsor keep no API text.
    const retired = [...gone, ...unsponsored].map((x) => x.id);
    if (retired.length) await db().update(schema.contentItems).set({ title: sql`${schema.contentItems.externalId}`, descHash: null }).where(inArray(schema.contentItems.id, retired));
    await db().update(schema.contentItems).set({ refreshedAt: new Date() }).where(inArray(schema.contentItems.id, chunk.map((x) => x.id)));
    bump(ctx.stats, "videosRefreshed", videos.length);
    void byId;
  }
  // Channels (title, image, subscriber count → audience band).
  const staleChannels = creators.filter((c) => c.tracked && !c.hidden && (!c.refreshedAt || c.refreshedAt < cutoff));
  for (let i = 0; i < staleChannels.length; i += 50) {
    if (timeLeft(ctx) < 30_000) break;
    const chunk = staleChannels.slice(i, i + 50);
    const j = await api<{ items?: { id: string; snippet?: { title: string; thumbnails?: { high?: { url: string } } }; statistics?: { subscriberCount?: string; hiddenSubscriberCount?: boolean } }[] }>("channels", { part: "snippet,statistics", id: chunk.map((c) => c.externalId).join(","), maxResults: "50" });
    const got = new Map((j?.items ?? []).map((x) => [x.id, x]));
    for (const c of chunk) {
      const x = got.get(c.externalId);
      if (!x) {
        await db().update(schema.creators).set({ tracked: false, refreshedAt: new Date(), lastError: "channel not returned by the API" }).where(eq(schema.creators.id, c.id));
        continue;
      }
      const subs = x.statistics?.hiddenSubscriberCount ? null : x.statistics?.subscriberCount ? Number(x.statistics.subscriberCount) : null;
      await db()
        .update(schema.creators)
        .set({ title: x.snippet?.title ?? c.title, imageUrl: x.snippet?.thumbnails?.high?.url ?? c.imageUrl, audience: subs, audienceBand: audienceBand(subs), refreshedAt: new Date() })
        .where(eq(schema.creators.id, c.id));
      bump(ctx.stats, "channelsRefreshed");
    }
  }
  await renewSubscriptions(ctx, creators.filter((c) => c.tracked && !c.hidden).map((c) => c.externalId));
}

/** Write the tracked list for the callback route, then subscribe / renew leases older than 5 days. */
export async function renewSubscriptions(ctx: StageContext, channelIds: string[]): Promise<void> {
  const secret = env.websubSecret();
  const file = (await getJson<YtChannelsFile>(YT_CHANNELS_KEY, { noCache: true })) ?? { updatedAt: "", channels: {} };
  const next: YtChannelsFile = { updatedAt: new Date().toISOString(), channels: {} };
  for (const id of channelIds) next.channels[id] = file.channels[id] ?? { subscribedAt: null };
  await putJson(YT_CHANNELS_KEY, next);
  if (!secret) {
    ctx.stats.noWebsubSecret = 1;
    return;
  }
  const callback = `${env.siteUrl()}/api/websub/youtube`;
  for (const id of channelIds) {
    if (timeLeft(ctx) < 15_000) break;
    const sub = next.channels[id];
    if (sub.subscribedAt && Date.now() - Date.parse(sub.subscribedAt) < RENEW_AFTER_MS) continue;
    const body = new URLSearchParams({ "hub.callback": callback, "hub.mode": "subscribe", "hub.topic": topicFor(id), "hub.verify": "async", "hub.secret": hubSecret(id, secret), "hub.lease_seconds": String(LEASE_SECONDS) });
    const res = await fetch(HUB, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body, cache: "no-store", signal: AbortSignal.timeout(15_000) });
    if (res.status === 202 || res.status === 204) {
      sub.subscribedAt = new Date().toISOString();
      bump(ctx.stats, "subscribed");
    } else bump(ctx.stats, "subscribeErrors");
  }
  // Unsubscribe channels no longer tracked.
  for (const id of Object.keys(file.channels).filter((x) => !(x in next.channels))) {
    if (!secret || timeLeft(ctx) < 10_000) break;
    const body = new URLSearchParams({ "hub.callback": callback, "hub.mode": "unsubscribe", "hub.topic": topicFor(id), "hub.verify": "async" });
    await fetch(HUB, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body, cache: "no-store", signal: AbortSignal.timeout(15_000) }).catch(() => null);
  }
  await putJson(YT_CHANNELS_KEY, next);
}
