/**
 * Podcasts.
 *  - Discovery (daily): Apple's public marketing-tools charts (rss.marketingtools.apple.com top 100 per country:
 *    robots.txt allows it) → iTunes Lookup by id (root /lookup?id=…, allowed; /*\/lookup? and /search* are
 *    disallowed for crawlers, so keyword search stays off) → creators rows with the feed URL. Plus the verified seed
 *    feeds in data/seeds/podcast-discovery.json.
 *  - Polling (hourly): lib/intel/feedPoll.ts for every podcast whose nextPollAt is due.
 * Audience: Apple publishes no listener counts, so audienceBand stays "unknown"; the chart rank is kept as rankHint.
 */
import seed from "../../../../data/seeds/podcast-discovery.json";
import { categoriesFromGenres } from "../classify";
import { pollDueFeeds, upsertCreators, sourceEnabled } from "../feedPoll";
import type { Fetcher } from "../fetcher";
import type { ResolveBudget } from "../resolve";
import { bump, timeLeft, type StageContext } from "../runs";

interface ChartResult {
  id: string;
  name: string;
  artistName?: string;
  url?: string;
  genres?: { name: string }[];
}

interface LookupResult {
  collectionId?: number;
  collectionName?: string;
  artistName?: string;
  feedUrl?: string;
  artworkUrl600?: string;
  genres?: string[];
  country?: string;
  collectionViewUrl?: string;
}

interface DiscoverySeed {
  verifiedAt: string;
  charts: { countries: string[]; url: string };
  feeds: { title: string; feedUrl: string; appleId?: string; url?: string; categories?: string[] }[];
}

const SEED = seed as unknown as DiscoverySeed;

export async function pollPodcasts(ctx: StageContext, f: Fetcher, budget: ResolveBudget): Promise<void> {
  await pollDueFeeds(ctx, f, { platforms: ["podcast"], source: "podcast_rss", maxFeeds: 150, concurrency: 6, resolveBudget: budget });
}

export async function discoverPodcasts(ctx: StageContext, f: Fetcher): Promise<void> {
  if (!(await sourceEnabled("podcast_rss"))) {
    ctx.stats.disabled = 1;
    return;
  }
  // 1. Seed feeds (verified by hand, see the seed file's verifiedAt).
  ctx.stats.seedAdded = await upsertCreators(
    SEED.feeds.map((s) => ({
      platform: "podcast" as const,
      externalId: s.appleId ? `apple:${s.appleId}` : `feed:${s.feedUrl}`,
      title: s.title,
      url: s.url ?? null,
      feedUrl: s.feedUrl,
      categories: s.categories ?? [],
      discoveredVia: "seed",
    })),
  );
  // 2. Apple charts.
  const ranked = new Map<string, { rank: number; chart: ChartResult; country: string }>();
  for (const country of SEED.charts.countries) {
    if (timeLeft(ctx) < 30_000) break;
    const url = SEED.charts.url.replace("{country}", country);
    const res = await f.fetch(url, { accept: "application/json", timeoutMs: 20_000 });
    if (!res.ok) {
      bump(ctx.stats, "chartErrors");
      continue;
    }
    try {
      const j = JSON.parse(res.text) as { feed?: { results?: ChartResult[] } };
      (j.feed?.results ?? []).forEach((r, i) => {
        const prev = ranked.get(r.id);
        if (!prev || i + 1 < prev.rank) ranked.set(r.id, { rank: i + 1, chart: r, country });
      });
      bump(ctx.stats, "charts");
    } catch {
      bump(ctx.stats, "chartErrors");
    }
  }
  ctx.stats.chartShows = ranked.size;
  // 3. Lookup feed URLs, 50 ids per request.
  const ids = [...ranked.keys()];
  const found: Parameters<typeof upsertCreators>[0] = [];
  for (let i = 0; i < ids.length; i += 50) {
    if (timeLeft(ctx) < 20_000) break;
    const chunk = ids.slice(i, i + 50);
    const res = await f.fetch(`https://itunes.apple.com/lookup?id=${chunk.join(",")}&entity=podcast`, { accept: "application/json", timeoutMs: 20_000 });
    if (!res.ok) {
      bump(ctx.stats, res.robotsBlocked ? "lookupRobotsBlocked" : "lookupErrors");
      continue;
    }
    try {
      const j = JSON.parse(res.text) as { results?: LookupResult[] };
      for (const r of j.results ?? []) {
        if (!r.collectionId || !r.feedUrl || !/^https?:\/\//.test(r.feedUrl)) continue;
        const rk = ranked.get(String(r.collectionId));
        found.push({
          platform: "podcast",
          externalId: `apple:${r.collectionId}`,
          title: r.collectionName ?? rk?.chart.name ?? "Untitled podcast",
          url: null,
          feedUrl: r.feedUrl,
          imageUrl: r.artworkUrl600 ?? null,
          author: r.artistName ?? rk?.chart.artistName ?? null,
          categories: categoriesFromGenres((r.genres ?? rk?.chart.genres?.map((g) => g.name) ?? []).filter((g) => g !== "Podcasts")),
          country: (rk?.country ?? r.country ?? "").slice(0, 2).toUpperCase() || null,
          rankHint: rk?.rank ?? null,
          discoveredVia: "apple-top",
        });
      }
    } catch {
      bump(ctx.stats, "lookupErrors");
    }
  }
  ctx.stats.lookedUp = found.length;
  ctx.stats.added = await upsertCreators(found);
}
