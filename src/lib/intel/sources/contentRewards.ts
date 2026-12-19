/**
 * Content Rewards pay-per-view campaigns (contentrewards.com; robots.txt allows /c/, disallows /api/). Hourly: diff
 * the public sitemap-campaigns.xml against the last run (state in the object store, not Neon) and fetch at most 60
 * new or updated campaign pages. Each page states the provider, the per-1,000-views rate per platform, min / max
 * payout, budget and budget left, and status — all read from the page (JSON-LD + its summary sentence).
 *
 * Campaigns are stored as creator_programs (kind cpm_campaign) only when the provider or the campaign's subject
 * matches a known brand by a non-ambiguous name; many providers are clipping agencies without a website, and we
 * never invent a brand domain. Unmatched campaigns stay in the state file (counted, available for review).
 * Events: campaign_new for a new matched campaign; campaign_budget_low when the budget left drops under 20%.
 */
import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getJson, putJson } from "@/lib/readmodel/store";
import { normName } from "../detect";
import { insertEvents, type EventInsert } from "../events";
import { sourceEnabled } from "../feedPoll";
import type { Fetcher } from "../fetcher";
import { bump, timeLeft, type StageContext } from "../runs";
import { decodeEntities, elements, firstElementText, slugify, stripElements, stripTags } from "../text";
import { MAX_PAGE_CHARS, programEvent, refreshOpenProgramFlag, uniqueProgramSlug } from "./programs";

export const CR_SITEMAP = "https://contentrewards.com/sitemap-campaigns.xml";
const STATE_KEY = "intel/contentrewards/state.json";
const MAX_PAGES = 60;

export interface Campaign {
  url: string;
  title: string;
  provider: string | null;
  publishedAt: string | null;
  cpmMin: number | null;
  cpmMax: number | null;
  minPayout: number | null;
  maxPayout: number | null;
  budgetTotal: number | null;
  budgetLeft: number | null;
  platforms: string[];
  status: "open" | "closed" | "unknown";
  statusText: string | null;
}

interface CrState {
  sitemap: Record<string, string>; // url → lastmod
  unmatched: Record<string, { provider: string | null; title: string; cpmMax: number | null; budgetTotal: number | null; seenAt: string }>;
}

export function parseSitemap(xml: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of xml.matchAll(/<url>\s*<loc>([^<]+)<\/loc>(?:\s*<lastmod>([^<]+)<\/lastmod>)?/g)) {
    const loc = decodeEntities(m[1].trim());
    if (/^https:\/\/contentrewards\.com\/c\/campaigns\/[0-9a-f-]{36}$/.test(loc)) out[loc] = m[2]?.trim() ?? "";
  }
  return out;
}

const money = (s: string | undefined | null) => (s ? Number(s.replace(/[$,]/g, "")) : null);
const PLATFORM_MAP: Record<string, string> = { instagram: "instagram", youtube: "youtube", tiktok: "tiktok", x: "x", twitter: "x", twitch: "twitch", facebook: "facebook", snapchat: "snapchat" };

/**
 * Status as the page states it: "$0 of $X budget left" is exhausted (closed) whatever the status line says; no
 * status line, or wording we do not know, stays "unknown" — never inferred as open.
 */
export function campaignStatus(statusText: string | null, budgetLeft: number | null): Campaign["status"] {
  if (budgetLeft !== null && budgetLeft <= 0) return "closed";
  if (!statusText) return "unknown";
  if (/ended|closed|paused|complete|exhausted/i.test(statusText)) return "closed";
  if (/accepting|live|active|open/i.test(statusText)) return "open";
  return "unknown";
}

/** Stored status: an unknown reading keeps what a page last confirmed; a new campaign starts as "unknown". */
export function nextCampaignStatus(parsed: Campaign["status"], prev: string | null | undefined): string {
  return parsed === "unknown" ? prev ?? "unknown" : parsed;
}

/**
 * Whether to announce a campaign (campaign_new, deduped per campaign): when it is first stored as confirmed open, or
 * when a campaign stored as "unknown" is confirmed open later (it was never announced).
 */
export function announceCampaign(prevStatus: string | null | undefined, nextStatus: string): boolean {
  return nextStatus === "open" && (prevStatus === undefined || prevStatus === null || prevStatus === "unknown");
}

export function parseCampaign(page: string, url: string): Campaign | null {
  // Bounded work on third-party HTML: capped size, bounded regexes, linear script removal.
  const html = page.length > MAX_PAGE_CHARS ? page.slice(0, MAX_PAGE_CHARS) : page;
  let title = stripTags(firstElementText(html, "title") ?? "");
  let provider: string | null = null;
  let publishedAt: string | null = null;
  const offers: number[] = [];
  for (const el of elements(html, "script", 200_000)) {
    if (!/application\/ld\+json/i.test(el.attrs)) continue;
    try {
      const j = JSON.parse(el.inner) as { "@graph"?: Record<string, unknown>[] };
      for (const g of j["@graph"] ?? []) {
        if (g["@type"] === "WebPage" && typeof g.datePublished === "string") publishedAt = g.datePublished;
        if (g["@type"] === "Service") {
          if (typeof g.name === "string") title = g.name;
          const p = g.provider as { name?: string } | undefined;
          if (p?.name) provider = p.name;
          for (const o of (g.offers as { priceSpecification?: { price?: string } }[] | undefined) ?? []) {
            const v = Number(o.priceSpecification?.price);
            if (Number.isFinite(v) && v > 0) offers.push(v);
          }
        }
      }
    } catch {
      /* ignore broken JSON-LD */
    }
  }
  const text = stripTags(stripElements(html, ["script"]));
  const lead = /pays creators\s+(?:up to\s+)?\$([\d.,]+)(?:\s*[–-]\s*\$([\d.,]+))?\s+per 1,000 views/i.exec(text);
  const budget = /\$([\d.,]+)\s+of\s+\$([\d.,]+)\s+budget left/i.exec(text);
  // Bounded runs: "[^.]+" rescans to the end of the text for every "Status:" that has no period after it.
  const status = /Status:\s*([^.]{1,200})\./i.exec(text);
  const plat = /Platforms:\s*([^.]{1,300})\./i.exec(text);
  const maxPayouts = [...text.matchAll(/Max payout\s*\$([\d.,]+)/gi)].map((m) => money(m[1]) ?? 0);
  const minPayouts = [...text.matchAll(/Min payout\s*\$([\d.,]+)/gi)].map((m) => money(m[1]) ?? 0);
  const cpmMin = lead ? money(lead[1]) : offers.length ? Math.min(...offers) : null;
  const cpmMax = lead ? money(lead[2] ?? lead[1]) : offers.length ? Math.max(...offers) : null;
  if (cpmMax === null && !budget) return null;
  const statusText = status?.[1]?.trim() ?? null;
  const budgetLeft = budget ? money(budget[1]) : null;
  return {
    url,
    title: title.replace(/\s+/g, " ").trim().slice(0, 200),
    provider,
    publishedAt,
    cpmMin,
    cpmMax,
    minPayout: minPayouts.length ? Math.min(...minPayouts) : null,
    maxPayout: maxPayouts.length ? Math.max(...maxPayouts) : null,
    budgetTotal: budget ? money(budget[2]) : null,
    budgetLeft,
    platforms: (plat?.[1] ?? "")
      .split(/,\s*|\s+and\s+/)
      .map((p) => PLATFORM_MAP[p.trim().toLowerCase()])
      .filter((p): p is string => !!p),
    status: campaignStatus(statusText, budgetLeft),
    statusText,
  };
}

/** Names to try against brand name aliases: the provider, and the campaign subject before " - " / " Clipping". */
export function campaignBrandNames(c: Pick<Campaign, "provider" | "title">): string[] {
  const out = new Set<string>();
  if (c.provider) out.add(normName(c.provider));
  const subject = c.title.split(/\s+[-–|:]\s+|\s+clipping\b|\s+campaign\b|\s+ugc\b/i)[0]?.trim();
  if (subject && subject.length >= 3 && subject.length <= 40) out.add(normName(subject));
  return [...out].filter((n) => n.length >= 3);
}

export async function syncContentRewards(ctx: StageContext, f: Fetcher): Promise<void> {
  if (!(await sourceEnabled("content_rewards"))) {
    ctx.stats.disabled = 1;
    return;
  }
  const res = await f.fetch(CR_SITEMAP, { accept: "application/xml, text/xml", timeoutMs: 20_000 });
  if (!res.ok || !res.text) {
    ctx.stats.sitemapError = res.status || 1;
    return;
  }
  const current = parseSitemap(res.text);
  ctx.stats.listed = Object.keys(current).length;
  const state = (await getJson<CrState>(STATE_KEY, { noCache: true })) ?? { sitemap: {}, unmatched: {} };
  const changed = Object.entries(current)
    .filter(([u, lm]) => state.sitemap[u] !== lm)
    .sort((a, b) => (b[1] ?? "").localeCompare(a[1] ?? ""));
  ctx.stats.changed = changed.length;
  const existing = changed.length
    ? await db().select().from(schema.creatorPrograms).where(inArray(schema.creatorPrograms.url, changed.slice(0, MAX_PAGES).map(([u]) => u)))
    : [];
  const byUrl = new Map(existing.map((p) => [p.url, p]));
  const events: EventInsert[] = [];
  const touched = new Set<number>();
  let fetched = 0;
  for (const [url, lastmod] of changed) {
    if (fetched >= MAX_PAGES || timeLeft(ctx) < 20_000) break;
    fetched++;
    const page = await f.fetch(url, { accept: "text/html", timeoutMs: 20_000, maxBytes: 2 * 1024 * 1024 });
    if (!page.ok || !page.text) {
      bump(ctx.stats, "errors");
      if (page.status === 404 || page.status === 410) state.sitemap[url] = lastmod;
      continue;
    }
    state.sitemap[url] = lastmod;
    const c = parseCampaign(page.text, url);
    if (!c) {
      bump(ctx.stats, "unparsed");
      continue;
    }
    const prev = byUrl.get(url);
    let brandId = prev?.brandId ?? null;
    let brand: { id: number; name: string; categories: string[]; parentId: number | null } | null = null;
    if (brandId === null) {
      const names = campaignBrandNames(c);
      const hits = names.length
        ? await db()
            .select({ brandId: schema.brandAliases.brandId, ambiguous: schema.brandAliases.ambiguous })
            .from(schema.brandAliases)
            .where(and(eq(schema.brandAliases.kind, "name"), inArray(schema.brandAliases.value, names)))
        : [];
      const hit = hits.find((h) => !h.ambiguous);
      brandId = hit?.brandId ?? null;
    }
    if (brandId !== null) {
      const [b] = await db().select({ id: schema.brands.id, name: schema.brands.name, categories: schema.brands.categories, parentId: schema.brands.parentId }).from(schema.brands).where(eq(schema.brands.id, brandId));
      brand = b ?? null;
    }
    if (!brand) {
      state.unmatched[url] = { provider: c.provider, title: c.title, cpmMax: c.cpmMax, budgetTotal: c.budgetTotal, seenAt: new Date().toISOString() };
      bump(ctx.stats, "unmatched");
      continue;
    }
    const at = new Date().toISOString();
    const fieldSources = Object.fromEntries(["payModel", "cpmUsd", "capPerPostUsd", "budgetTotalUsd", "budgetRemainingUsd", "status"].map((k) => [k, { url, at }]));
    const values = {
      payModel: "cpm",
      cpmUsd: c.cpmMax,
      capPerPostUsd: c.maxPayout !== null ? Math.round(c.maxPayout) : null,
      budgetTotalUsd: c.budgetTotal !== null ? Math.round(c.budgetTotal) : null,
      budgetRemainingUsd: c.budgetLeft !== null ? Math.round(c.budgetLeft) : null,
      platforms: c.platforms,
      // Only a status the page states is published; campaign_new below fires for confirmed "open" only.
      status: nextCampaignStatus(c.status, prev?.status),
      lastCheckedAt: new Date(),
      fieldSources,
    };
    if (prev) {
      const wasLow = prev.budgetTotalUsd && prev.budgetRemainingUsd !== null ? prev.budgetRemainingUsd / prev.budgetTotalUsd < 0.2 : false;
      const isLow = values.budgetTotalUsd && values.budgetRemainingUsd !== null ? values.budgetRemainingUsd / values.budgetTotalUsd < 0.2 : false;
      const changedFields = (["cpmUsd", "capPerPostUsd", "budgetTotalUsd", "status"] as const).filter((k) => String(prev[k]) !== String(values[k]));
      await db().update(schema.creatorPrograms).set({ ...values, ...(changedFields.length ? { lastChangedAt: new Date() } : {}) }).where(eq(schema.creatorPrograms.id, prev.id));
      if (changedFields.length) await db().insert(schema.programChanges).values({ programId: prev.id, before: Object.fromEntries(changedFields.map((k) => [k, prev[k]])), after: Object.fromEntries(changedFields.map((k) => [k, values[k]])), fields: changedFields });
      if (isLow && !wasLow && values.status === "open") events.push(programEvent("campaign_budget_low", { ...prev, ...values }, brand, { budgetRemainingUsd: values.budgetRemainingUsd, budgetTotalUsd: values.budgetTotalUsd }, undefined, "low"));
      // First confirmed "open" for a campaign stored while its status was unknown: announce it now (same dedupe key).
      if (announceCampaign(prev.status, values.status)) events.push(programEvent("campaign_new", { ...prev, ...values }, brand, { cpmUsd: c.cpmMax, budgetTotalUsd: values.budgetTotalUsd }, undefined, "new"));
      touched.add(prev.brandId);
      continue;
    }
    const slug = await uniqueProgramSlug(`${slugify(brand.name)}-${slugify(c.title).slice(0, 40)}`);
    const inserted = await db()
      .insert(schema.creatorPrograms)
      .values({
        brandId: brand.id,
        slug,
        title: c.title,
        url,
        applyUrl: url,
        kind: "cpm_campaign",
        platformHost: "content_rewards",
        categories: brand.categories,
        summary: null,
        reviewState: "auto",
        source: "content_rewards",
        confidence: 85,
        ...values,
      })
      .onConflictDoNothing()
      .returning();
    if (inserted[0]) {
      bump(ctx.stats, "added");
      touched.add(brand.id);
      if (announceCampaign(null, values.status)) events.push(programEvent("campaign_new", inserted[0], brand, { cpmUsd: c.cpmMax, budgetTotalUsd: values.budgetTotalUsd }, undefined, "new"));
    }
  }
  // Campaigns no longer in the sitemap: closed.
  const gone = Object.keys(state.sitemap).filter((u) => !(u in current));
  if (gone.length) {
    await db().update(schema.creatorPrograms).set({ status: "closed", lastCheckedAt: new Date() }).where(inArray(schema.creatorPrograms.url, gone.slice(0, 500)));
    for (const u of gone) {
      delete state.sitemap[u];
      delete state.unmatched[u];
    }
  }
  ctx.stats.fetched = fetched;
  ctx.stats.events = await insertEvents(events);
  await putJson(STATE_KEY, state);
  await refreshOpenProgramFlag([...touched]);
}
