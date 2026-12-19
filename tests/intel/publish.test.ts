/** Read-model publishing helpers, event timing and feed cadence (pure parts). */
import { describe, expect, it } from "vitest";
import {
  contentHashOf,
  isIndexable,
  isoWeek,
  monthSeries,
  newSponsorsCutoff,
  pathForKey,
  platformCard,
  prunableKeys,
  sitemapCategorySlugs,
  startOfIsoWeek,
} from "@/lib/readmodel/publish";
import { RM_PREFIX, type BrandCard } from "@/lib/readmodel/types";
import { isBackfill, isLate } from "@/lib/intel/events";
import { failureDelay, nextPollDelay, slugHints, ownDomains } from "@/lib/intel/feedPoll";
import type { FeedItem } from "@/lib/intel/feed";

const H = 3_600_000;
const D = 24 * H;

describe("publish helpers", () => {
  it("ISO weeks", () => {
    expect(isoWeek(new Date("2026-12-19T12:00:00Z"))).toBe("2026-w51");
    expect(isoWeek(new Date("2027-01-01T00:00:00Z"))).toBe("2026-w53");
    expect(isoWeek(new Date("2026-01-01T00:00:00Z"))).toBe("2026-w01");
  });

  it("12-month series, zero-filled, oldest first", () => {
    const s = monthSeries(new Map([["2026-12", 4], ["2026-01", 1]]), new Date("2026-12-19T00:00:00Z"));
    expect(s).toHaveLength(12);
    expect(s[0]).toEqual({ month: "2026-01", count: 1 });
    expect(s[11]).toEqual({ month: "2026-12", count: 4 });
    expect(s[5].count).toBe(0);
  });

  it("indexable = 3+ public sponsorships in 12 months or an open program", () => {
    expect(isIndexable(3, false)).toBe(true);
    expect(isIndexable(2, false)).toBe(false);
    expect(isIndexable(0, true)).toBe(true);
  });

  it("maps changed keys to public paths; creator pages and non-indexable brands are never pinged", () => {
    const idx = new Set(["workos"]);
    expect(pathForKey(`${RM_PREFIX}home.json`, idx)).toBe("/");
    expect(pathForKey(`${RM_PREFIX}brand/workos.json`, idx)).toBe("/brands/workos");
    expect(pathForKey(`${RM_PREFIX}brand/tiny.json`, idx)).toBeNull();
    expect(pathForKey(`${RM_PREFIX}category/ai-tools.json`, idx)).toBe("/sponsors/ai-tools");
    expect(pathForKey(`${RM_PREFIX}new-sponsors/2026-w51.json`, idx)).toBe("/new-sponsors/2026-w51");
    expect(pathForKey(`${RM_PREFIX}creator/lennys-newsletter.json`, idx)).toBeNull();
    expect(pathForKey(`${RM_PREFIX}sitemap.json`, idx)).toBeNull();
  });

  it("platform pages exist for real categories only (no 'all' snapshot that no route reads)", () => {
    const idx = new Set<string>();
    expect(pathForKey(`${RM_PREFIX}podcast-sponsors/ai-tools.json`, idx)).toBe("/podcast-sponsors/ai-tools");
    expect(pathForKey(`${RM_PREFIX}podcast-sponsors/all.json`, idx)).toBeNull();
    expect(pathForKey(`${RM_PREFIX}newsletter-sponsors/all.json`, idx)).toBeNull();
  });

  it("new-sponsor weeks are rebuilt whole: the cutoff is a Monday 00:00 UTC", () => {
    const now = new Date("2026-12-19T12:00:00Z"); // Saturday of 2026-w51
    expect(startOfIsoWeek(now).toISOString()).toBe("2026-12-14T00:00:00.000Z");
    expect(new Date(newSponsorsCutoff(now, 2)).toISOString()).toBe("2026-12-07T00:00:00.000Z");
    expect(isoWeek(new Date(newSponsorsCutoff(now, 2)))).toBe("2026-w50");
    expect(new Date(newSponsorsCutoff(now, 12)).getUTCDay()).toBe(1);
    expect(startOfIsoWeek(new Date("2026-12-14T00:00:00Z")).toISOString()).toBe("2026-12-14T00:00:00.000Z");
    expect(startOfIsoWeek(new Date("2026-12-20T23:59:59Z")).toISOString()).toBe("2026-12-14T00:00:00.000Z");
  });

  it("prunes brand / creator pages every run, everything else only on clean full runs", () => {
    const keys = [`${RM_PREFIX}brand/kept.json`, `${RM_PREFIX}brand/hidden.json`, `${RM_PREFIX}creator/gone.json`, `${RM_PREFIX}category/old.json`];
    const produced = new Set([`${RM_PREFIX}brand/kept.json`]);
    expect(prunableKeys(keys, produced, { all: false, brands: true, creators: false })).toEqual([`${RM_PREFIX}brand/hidden.json`]);
    expect(prunableKeys(keys, produced, { all: false, brands: true, creators: true })).toEqual([`${RM_PREFIX}brand/hidden.json`, `${RM_PREFIX}creator/gone.json`]);
    expect(prunableKeys(keys, produced, { all: true, brands: true, creators: true })).toHaveLength(3);
  });

  it("sitemap lists only indexable category pages, platform pages as paths", () => {
    const slugs = sitemapCategorySlugs(
      [
        { slug: "ai-tools", brands: 9 },
        { slug: "finance", brands: 2 },
      ],
      [
        { platform: "podcast", slug: "ai-tools", brands: 5 },
        { platform: "newsletter", slug: "ai-tools", brands: 1 },
        { platform: "podcast", slug: "all", brands: 50 },
      ],
    );
    expect(slugs).toEqual(["ai-tools", "podcast-sponsors/ai-tools"]);
  });

  it("platform cards carry that platform's own counters", () => {
    const c = { slug: "x", sponsorships30d: 9, sponsorships90d: 20, sponsorshipsAll: 50, creators90d: 12 } as BrandCard;
    expect(platformCard(c, "podcast", { s30: 1, s90: 3, total: 4, c90: 2 })).toMatchObject({ sponsorships30d: 1, sponsorships90d: 3, sponsorshipsAll: 4, creators90d: 2, countsScope: "podcast" });
    expect(platformCard(c, "newsletter", undefined)).toMatchObject({ sponsorships90d: 0, creators90d: 0, countsScope: "newsletter" });
    expect(c.sponsorships90d).toBe(20); // the all-platform card is untouched
  });

  it("content hash ignores meta", () => {
    expect(contentHashOf({ meta: { generatedAt: "a" }, rows: [1] })).toBe(contentHashOf({ meta: { generatedAt: "b" }, rows: [1] }));
    expect(contentHashOf({ rows: [1] })).not.toBe(contentHashOf({ rows: [2] }));
  });
});

describe("event timing", () => {
  const now = new Date("2026-12-19T12:00:00Z");
  it("old items and brand-new creators are backfill, not alerts", () => {
    expect(isBackfill(new Date(now.getTime() - 8 * D), now, new Date(now.getTime() - 90 * D))).toBe(true);
    expect(isBackfill(new Date(now.getTime() - 1 * D), now, new Date(now.getTime() - 90 * D))).toBe(false);
    expect(isBackfill(new Date(now.getTime() - 1 * D), now, new Date(now.getTime() - 1 * H))).toBe(true);
    expect(isBackfill(null, now, null, true)).toBe(true);
    expect(isLate(new Date(now.getTime() - 8 * D), now)).toBe(true);
    expect(isLate(null, now)).toBe(false);
  });
});

describe("feed cadence", () => {
  const items = (gapMs: number, n = 6): FeedItem[] =>
    Array.from({ length: n }, (_, i) => ({ id: String(i), title: "t", link: null, body: "", publishedAt: new Date(Date.now() - i * gapMs) }) as unknown as FeedItem);

  it("daily shows every 2–6 h, weekly 12–24 h, dormant weekly", () => {
    const daily = nextPollDelay(items(D), null, false);
    expect(daily).toBeGreaterThanOrEqual(6 * H * 0.9);
    expect(daily).toBeLessThanOrEqual(6 * H * 1.1);
    expect(nextPollDelay(items(D), 10, false)).toBeLessThanOrEqual(2 * H * 1.1);
    const weekly = nextPollDelay(items(7 * D), null, false);
    expect(weekly).toBeGreaterThanOrEqual(24 * H * 0.9);
    expect(weekly).toBeLessThanOrEqual(24 * H * 1.1);
    const dormant = nextPollDelay(items(7 * D).map((i) => ({ ...i, publishedAt: new Date((i.publishedAt as Date).getTime() - 90 * D) })), null, false);
    expect(dormant).toBeGreaterThanOrEqual(7 * D * 0.9);
  });

  it("backs off failures up to a week", () => {
    expect(failureDelay(0)).toBe(H);
    expect(failureDelay(3)).toBe(8 * H);
    expect(failureDelay(50)).toBe(7 * D);
  });

  it("derives creator self-link hints", () => {
    const c = { title: "Lenny's Podcast", slug: "lennys-podcast", url: "https://www.lennysnewsletter.com", feedUrl: "https://api.substack.com/feed/podcast/10845.rss", author: "Lenny Rachitsky" };
    expect(slugHints(c)).toEqual(expect.arrayContaining(["lennys", "lenny", "lennysnewsletter"]));
    expect(ownDomains(c)).toEqual(["lennysnewsletter.com", "substack.com"]);
  });
});
