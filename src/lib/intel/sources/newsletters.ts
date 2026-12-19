/**
 * Newsletters and blogs that carry sponsors, polled through their public RSS / Atom feeds only (Substack: RSS only,
 * per its terms). The list is data/seeds/newsletters.json (every feed fetched and checked for sponsor blocks before
 * it was added); scripts/seed.ts loads it into creators. Detection handles sponsor headers ("Brought to you by",
 * "Today's partner", "[Sponsor]" posts), trailing "Name sponsor" labels and paid-email UTMs.
 */
import { pollDueFeeds } from "../feedPoll";
import type { Fetcher } from "../fetcher";
import type { ResolveBudget } from "../resolve";
import type { StageContext } from "../runs";

export async function pollNewsletters(ctx: StageContext, f: Fetcher, budget: ResolveBudget): Promise<void> {
  await pollDueFeeds(ctx, f, { platforms: ["newsletter", "blog"], source: "newsletter_rss", maxFeeds: 120, concurrency: 6, resolveBudget: budget });
}
