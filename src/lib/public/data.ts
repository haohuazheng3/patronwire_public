/**
 * Read-model access for public pages. The ONLY data source of a public render: JSON snapshots in the object store
 * (lib/readmodel/store.ts), cached by Next's data cache and tagged "rm" so the hourly cycle's revalidateTag
 * refreshes every page at once. Nothing here may import the database: public traffic never wakes Neon.
 *
 * Every getter returns null when the snapshot is missing (fresh install, store down): pages show an honest empty
 * state instead of numbers we do not have. Slugs from URLs are validated before they become store keys.
 */
import { getJson } from "@/lib/readmodel/store";
import {
  rmKey,
  type BrandIndex,
  type BrandProfile,
  type CategorySnapshot,
  type CreatorProfile,
  type FeedSnapshot,
  type HomeSnapshot,
  type NewSponsorsWeek,
  type ProgramIndex,
  type SitemapIndex,
  type StatsSnapshot,
} from "@/lib/readmodel/types";
import { CATEGORIES, CATEGORY_BY_SLUG } from "@/lib/intel/taxonomy";
import { WEEK_RE, sortWeeksDesc, isoWeekOf, weekKey } from "./week";

/** URL slugs we accept as store keys: lower-case letters, digits and single dashes. Blocks traversal and junk. */
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,118}[a-z0-9])?$/;

export function validSlug(s: string): boolean {
  return SLUG_RE.test(s);
}

export async function getHome(): Promise<HomeSnapshot | null> {
  return getJson<HomeSnapshot>(rmKey.home());
}

export async function getBrandIndex(): Promise<BrandIndex | null> {
  return getJson<BrandIndex>(rmKey.brands());
}

export async function getBrand(slug: string): Promise<BrandProfile | null> {
  if (!validSlug(slug)) return null;
  return getJson<BrandProfile>(rmKey.brand(slug));
}

export async function getCreator(slug: string): Promise<CreatorProfile | null> {
  if (!validSlug(slug)) return null;
  return getJson<CreatorProfile>(rmKey.creator(slug));
}

export async function getCategory(slug: string): Promise<CategorySnapshot | null> {
  if (!CATEGORY_BY_SLUG[slug]) return null;
  return getJson<CategorySnapshot>(rmKey.category(slug));
}

export async function getPlatformCategory(platform: "podcast" | "newsletter", slug: string): Promise<CategorySnapshot | null> {
  if (!CATEGORY_BY_SLUG[slug]) return null;
  return getJson<CategorySnapshot>(rmKey.platformCategory(platform, slug));
}

const PLATFORM_SCOPES = ["podcast", "newsletter"] as const;

/**
 * Brand count of every platform category page, keyed by its path without the leading slash
 * ("podcast-sponsors/ai-tools" → 12), from the same snapshots those pages render (so the sitemap applies exactly
 * their categoryIndexable rule). Null when none could be read (store missing): the sitemap then adds nothing.
 * Object store only, through the data cache — never the database.
 */
export async function getPlatformCategoryBrands(): Promise<Map<string, number> | null> {
  const jobs = PLATFORM_SCOPES.flatMap((platform) => CATEGORIES.map((c) => ({ platform, slug: c.slug })));
  const snaps = await Promise.all(jobs.map((j) => getPlatformCategory(j.platform, j.slug)));
  if (snaps.every((s) => s === null)) return null;
  return new Map(jobs.map((j, i) => [`${j.platform}-sponsors/${j.slug}`, snaps[i]?.stats.brands ?? 0]));
}

export async function getFeed(): Promise<FeedSnapshot | null> {
  return getJson<FeedSnapshot>(rmKey.feed());
}

export async function getPrograms(): Promise<ProgramIndex | null> {
  return getJson<ProgramIndex>(rmKey.programs());
}

export async function getSitemapIndex(): Promise<SitemapIndex | null> {
  return getJson<SitemapIndex>(rmKey.sitemap());
}

export async function getStats(): Promise<StatsSnapshot | null> {
  return getJson<StatsSnapshot>(rmKey.stats());
}

export async function getNewSponsorsWeek(week: string): Promise<NewSponsorsWeek | null> {
  if (!WEEK_RE.test(week)) return null;
  return getJson<NewSponsorsWeek>(rmKey.newSponsorsWeek(week));
}

/**
 * Archive weeks, newest first: from the sitemap snapshot; when it is missing, the last few calendar weeks are
 * probed so a fresh install still finds a published week.
 */
export async function getNewSponsorWeeks(): Promise<string[]> {
  const sm = await getSitemapIndex();
  if (sm && sm.newSponsorWeeks.length > 0) return sortWeeksDesc(sm.newSponsorWeeks);
  const out: string[] = [];
  const now = Date.now();
  for (let i = 0; i < 3; i++) {
    const key = weekKey(isoWeekOf(new Date(now - i * 7 * 86_400_000)));
    if (await getNewSponsorsWeek(key)) out.push(key);
  }
  return out;
}

/** The newest published week and its snapshot, or nulls. */
export async function getLatestNewSponsors(): Promise<{ weeks: string[]; latest: NewSponsorsWeek | null }> {
  const weeks = await getNewSponsorWeeks();
  for (const w of weeks.slice(0, 3)) {
    const snap = await getNewSponsorsWeek(w);
    if (snap) return { weeks, latest: snap };
  }
  return { weeks, latest: null };
}
