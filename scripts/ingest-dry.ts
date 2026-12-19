/**
 * Dry run of the feed pipeline against live public feeds: fetch (robots-respecting, PatronWireBot UA), parse,
 * detect, resolve short links once, and print what would be stored. Never touches the database or object store.
 *
 *   npx tsx scripts/ingest-dry.ts                      the three default feeds below
 *   npx tsx scripts/ingest-dry.ts <feedUrl> [...]      any public RSS / Atom feeds
 *   --items=N   newest N items per feed (default 12)
 */
import { CONFIDENCE } from "@/lib/intel/taxonomy";
import { detect, type SponsorCandidate } from "@/lib/intel/detect";
import { newestItemAt, parseFeed } from "@/lib/intel/feed";
import { Fetcher } from "@/lib/intel/fetcher";
import { nextPollDelay, ownDomains, slugHints } from "@/lib/intel/feedPoll";
import { resolveOne } from "@/lib/intel/resolve";
import { normaliseLine, templateLines, toBlocks } from "@/lib/intel/text";

const DEFAULT_FEEDS = [
  { feedUrl: "https://www.lennysnewsletter.com/feed", platform: "newsletter" as const },
  { feedUrl: "https://lexfridman.com/feed/podcast/", platform: "podcast" as const },
  { feedUrl: "https://sreweekly.com/feed/", platform: "newsletter" as const },
];

function fmt(c: SponsorCandidate): string {
  const grade = c.confidence >= CONFIDENCE.public ? "public" : c.confidence >= CONFIDENCE.feed ? "feed" : "below";
  const who = c.domain ?? c.brandName ?? c.nameHint ?? c.key;
  return `${String(c.confidence).padStart(3)} ${grade.padEnd(6)} ${c.kind.padEnd(9)} ${who}${c.promoCode ? ` code=${c.promoCode}` : ""}  [${c.signals.join(",")}]`;
}

async function main() {
  const args = process.argv.slice(2);
  const itemsArg = Number(args.find((a) => a.startsWith("--items="))?.slice(8) ?? 12);
  const urls = args.filter((a) => /^https?:\/\//.test(a));
  const feeds = urls.length ? urls.map((feedUrl) => ({ feedUrl, platform: "newsletter" as const })) : DEFAULT_FEEDS;
  const f = new Fetcher({ deadline: Date.now() + 5 * 60_000 });

  for (const feedDef of feeds) {
    const t0 = Date.now();
    const res = await f.fetch(feedDef.feedUrl, { accept: "application/rss+xml, application/atom+xml, application/xml;q=0.9, */*;q=0.5", timeoutMs: 30_000 });
    console.log(`\n=== ${feedDef.feedUrl}  HTTP ${res.status}${res.robotsBlocked ? " (robots.txt disallows)" : ""}${res.truncated ? " (truncated)" : ""}  ${Date.now() - t0} ms`);
    const feed = res.ok && res.text ? parseFeed(res.text, { truncated: res.truncated }) : null;
    if (!feed) {
      console.log(`  no feed: ${res.error ?? "unparseable"}`);
      continue;
    }
    const creator = { title: feed.title ?? feedDef.feedUrl, slug: "", url: feed.link ?? null, feedUrl: feedDef.feedUrl, author: feed.author ?? null };
    const own = ownDomains(creator, feed);
    const hints = slugHints(creator);
    const recent = feed.items.slice(0, 40);
    const tpl = recent.length >= 8 ? templateLines(recent.map((i) => toBlocks(i.body).map((b) => normaliseLine(b.text))), 5) : new Set<string>();
    const nextPollH = (nextPollDelay(feed.items, null, false) / 3_600_000).toFixed(1);
    console.log(`  "${feed.title}" · ${feed.items.length} items · newest ${newestItemAt(feed.items)?.toISOString() ?? "?"} · own=${own.join(",")} · template lines=${tpl.size} · next poll ≈ ${nextPollH} h`);

    const ctx = { ownDomains: own, slugHints: hints, templateLines: tpl };
    let withSponsors = 0;
    let publicGrade = 0;
    for (const item of feed.items.slice(0, itemsArg)) {
      let r = detect({ platform: feedDef.platform, title: item.title, body: item.body, itemLink: item.link, creator: ctx });
      const needs = r.candidates.filter((c) => c.needsResolve && c.rawUrl).slice(0, 4);
      if (needs.length) {
        const resolved = new Map<string, string>();
        for (const c of needs) {
          const out = await resolveOne(c.rawUrl as string, f);
          if (out.finalUrl) resolved.set(c.rawUrl as string, out.finalUrl);
        }
        r = detect({ platform: feedDef.platform, title: item.title, body: item.body, itemLink: item.link, creator: ctx, resolved });
      }
      const kept = r.candidates.filter((c) => !c.needsResolve && c.confidence >= CONFIDENCE.feed);
      const date = item.publishedAt?.toISOString().slice(0, 10) ?? "????-??-??";
      if (!kept.length) {
        console.log(`  ${date}  ${item.title?.slice(0, 70) ?? ""}  — none${r.dai ? " (dynamic ads)" : ""}`);
        continue;
      }
      withSponsors++;
      publicGrade += kept.filter((c) => c.confidence >= CONFIDENCE.public).length;
      console.log(`  ${date}  ${item.title?.slice(0, 70) ?? ""}`);
      for (const c of kept) {
        console.log(`      ${fmt(c)}`);
        console.log(`          “${c.evidence.slice(0, 140)}${c.evidence.length > 140 ? "…" : ""}”`);
      }
    }
    console.log(`  → ${withSponsors}/${Math.min(itemsArg, feed.items.length)} items with sponsors, ${publicGrade} public-grade candidates`);
  }
  const s = f.stats;
  console.log(`\nfetcher: ${JSON.stringify(s)}`);
}

main()
  .then(() => process.exit(0))
  .catch((e: unknown) => {
    console.error(e);
    process.exit(1);
  });
