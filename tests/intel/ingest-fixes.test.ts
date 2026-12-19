/**
 * Ingest hardening: linear-time HTML handling, link resolution that never asks never-fetch hosts, store-side merges,
 * detector section limits, source-specific status rules. Pure functions only (no database, no network).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { decodeEntities, elements, firstElementText, htmlToBlocks, normaliseLine, openTags, stripElements, stripElementsWhere, stripTags } from "@/lib/intel/text";
import { diffTerms, mainText, roleEmail } from "@/lib/intel/programExtract";
import { storedTerms, termsToColumns, wholeUsd } from "@/lib/intel/sources/programs";
import { mergeSightings, type Sighting, homepageFacts } from "@/lib/intel/brands";
import { mergePlans, type RowPlan } from "@/lib/intel/pipeline";
import { itemId, MAX_ITEM_BODY, parseFeed } from "@/lib/intel/feed";
import { itemSourceUrl, uniqueItems } from "@/lib/intel/feedPoll";
import { detect, isSolicitation } from "@/lib/intel/detect";
import { CONFIDENCE } from "@/lib/intel/taxonomy";
import { boardOwnership, isBoardMiss, parseJobs } from "@/lib/intel/sources/ats";
import { announceCampaign, campaignStatus, nextCampaignStatus, parseCampaign } from "@/lib/intel/sources/contentRewards";
import { firstChannelId, parseNotification } from "@/lib/intel/sources/youtube";
import { metaRefreshTarget, resolveOne, STATUS_REFUSED } from "@/lib/intel/resolve";
import { classifyUrl, isForwardingInfra, isInfraDomain } from "@/lib/intel/domains";
import type { Fetcher, FetchResult } from "@/lib/intel/fetcher";
import type { ProgramTerms } from "@/lib/intel/programExtract";
import type { FeedItem } from "@/lib/intel/feed";

const fx = (p: string) => readFileSync(`tests/intel/fixtures/${p}`, "utf8");

/** Wall time of fn in ms. */
function timed(fn: () => void): number {
  const t0 = performance.now();
  fn();
  return performance.now() - t0;
}

describe("linear-time HTML handling (sec-2)", () => {
  it("unterminated attribute quotes and unclosed tags do not go quadratic", () => {
    const evil = '<a x="'.repeat(100_000);
    expect(timed(() => htmlToBlocks(evil))).toBeLessThan(2000);
    const unclosed = "<script>".repeat(50_000) + "text";
    expect(timed(() => stripElements(unclosed, ["script", "style"]))).toBeLessThan(2000);
    expect(timed(() => mainText("<nav>".repeat(50_000)))).toBeLessThan(2000);
    expect(timed(() => stripTags("<".repeat(200_000)))).toBeLessThan(2000);
    expect(timed(() => homepageFacts('<meta content="'.repeat(50_000), "https://example.com/", "example.com"))).toBeLessThan(2000);
    expect(timed(() => metaRefreshTarget('<meta http-equiv="refresh" content="'.repeat(20_000), "https://example.com/"))).toBeLessThan(2000);
  });

  it("page-level parsers stay linear on hostile pages (consent boxes, JSON-LD, status lines, URL runs)", () => {
    const page = 512 * 1024;
    const rep = (x: string) => x.repeat(Math.ceil(page / x.length)).slice(0, page);
    expect(timed(() => mainText(rep("<div class='cookie' ")))).toBeLessThan(2000);
    expect(timed(() => mainText(rep('<div id="cookiecookie"class=\'cookie\'')))).toBeLessThan(2000);
    expect(timed(() => parseCampaign(rep("Status: "), "https://contentrewards.com/c/campaigns/x"))).toBeLessThan(2000);
    expect(timed(() => parseCampaign(rep("<script type=application/ld+json>"), "https://contentrewards.com/c/campaigns/x"))).toBeLessThan(2000);
    expect(timed(() => metaRefreshTarget(rep("<meta http-equiv=refresh "), "https://example.com/"))).toBeLessThan(1000);
    expect(timed(() => normaliseLine("http://".repeat(10_000)))).toBeLessThan(1000);
  });

  it("stripTags matches the bounded-regex form and stays linear", () => {
    const viaRegex = (x: string) => decodeEntities(x.replace(/<[^>]{0,2000}>/g, " ")).replace(/\s+/g, " ").trim();
    const samples = ["a<b<c>d", "x<y", "<p>Hi</p> there", `x<${"y".repeat(2001)}>z<b>w`, `<<${"q".repeat(1999)}>>`, "a > b < c", "<>", "1 < 2 and 3 > 2"];
    for (const x of samples) expect(stripTags(x)).toBe(viaRegex(x));
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    for (let n = 0; n < 300; n++) {
      let x = "";
      for (let k = 0; k < 40; k++) x += "<>a b&"[Math.floor(rnd() * 6)];
      expect(stripTags(x)).toBe(viaRegex(x));
    }
    expect(timed(() => stripTags(`${"<".repeat(300_000)}>`))).toBeLessThan(1000);
  });

  it("a hostile pubDate does not stall the feed parser", () => {
    const xml = `<rss><channel><title>t</title><item><guid>g</guid><title>a</title><pubDate>Mon${" ".repeat(60_000)}x</pubDate></item></channel></rss>`;
    expect(timed(() => parseFeed(xml))).toBeLessThan(1000);
  });

  it("the linear walkers read what the regexes read", () => {
    expect(firstElementText("<head><TITLE>Acme &amp; Co</TITLE></head>", "title")).toBe("Acme &amp; Co");
    expect(firstElementText("<title>never closed", "title")).toBeNull();
    expect([...elements('<script type="application/ld+json">{"a":1}</script><script>x</script><script type="application/ld+json">{"b":2}</script>', "script", 1000)].map((e) => e.inner)).toEqual(['{"a":1}', "x", '{"b":2}']);
    expect(stripElementsWhere('a<div class="cookie-banner">accept</div>b<div class="main">keep</div>', "div", (attrs) => /cookie/.test(attrs))).toBe("a b<div class=\"main\">keep</div>");
    expect([...openTags('<meta charset="utf-8"><meta http-equiv="refresh" content="0;url=/x">', "meta")].map((t) => t.attrs.trim())).toEqual(['charset="utf-8"', 'http-equiv="refresh" content="0;url=/x"']);
    expect(metaRefreshTarget('<html><head><meta http-equiv="refresh" content="0; url=\'https://example.com/landing\'"></head></html>', "https://short.example/")).toBe("https://example.com/landing");
    expect(mainText('<p>Join our program</p><div class="cookie-consent"><p>We use cookies</p></div><p>Earn 30%</p>').text).toBe("Join our program\nEarn 30%");
  });

  it("still reads ordinary markup: links, skipped elements, self-closing tags", () => {
    const blocks = htmlToBlocks('<p>Hello <a href="https://example.com/x?a=1&amp;b=2">there</a></p><script>var s="<p>no</p>";</script><p>after<br/>line</p>');
    expect(blocks.map((b) => b.text)).toEqual(["Hello there", "after", "line"]);
    expect(blocks[0].links[0].url).toBe("https://example.com/x?a=1&b=2");
    expect(stripElements("a<nav>menu</nav>b<!-- c -->d", ["nav"])).toBe("a b d");
  });

  it("feed item bodies are capped before detection", () => {
    const body = "x".repeat(MAX_ITEM_BODY + 5000);
    const feed = parseFeed(`<rss><channel><title>t</title><item><guid>g1</guid><title>a</title><description>${body}</description></item></channel></rss>`);
    expect(feed?.items[0].body.length).toBe(MAX_ITEM_BODY);
  });
});

describe("WebSub notifications (sec-2)", () => {
  const note = '<feed><entry><yt:videoId>dQw4w9WgXcQ</yt:videoId><yt:channelId>UC_x5XG1OV2P6uZZ5FSM9Ttw</yt:channelId></entry></feed>';
  it("parses entries and the first channel id with indexOf scans", () => {
    expect(parseNotification(note)).toEqual([{ videoId: "dQw4w9WgXcQ", channelId: "UC_x5XG1OV2P6uZZ5FSM9Ttw" }]);
    expect(firstChannelId(note)).toBe("UC_x5XG1OV2P6uZZ5FSM9Ttw");
    expect(firstChannelId("<feed><yt:channelId>not-a-channel</yt:channelId></feed>")).toBeNull();
    expect(timed(() => parseNotification("<entry>".repeat(30_000)))).toBeLessThan(1000);
  });
});

describe("link resolution never asks never-fetch hosts (ing-1, sec-3)", () => {
  const reply = (over: Partial<FetchResult>): FetchResult => ({ url: "", finalUrl: "", status: 200, ok: true, notModified: false, robotsBlocked: false, headers: null, text: "", bytes: 0, truncated: false, etag: null, lastModified: null, contentType: "", location: null, ms: 0, ...over });
  const fakeFetcher = (impl: (url: string) => FetchResult) => {
    const fetch = vi.fn(async (url: string) => impl(url));
    return { f: { fetch } as unknown as Fetcher, fetch };
  };

  it("Impact links are fingerprint-only: zero requests", async () => {
    const { f, fetch } = fakeFetcher(() => reply({}));
    await resolveOne("https://shopify.pxf.io/c/123/456/789", f);
    await resolveOne("https://example.sjv.io/c/1/2/3", f);
    expect(fetch).not.toHaveBeenCalled();
    expect(classifyUrl("https://acme.partnerlinks.io/abc")).toMatchObject({ type: "affiliate", network: "partnerstack", resolve: false, merchantKey: "partnerstack:acme" });
    expect(isInfraDomain("partnerstack.com")).toBe(true);
    expect(isInfraDomain("impact.com")).toBe(true);
    expect(isInfraDomain("linkedin.com")).toBe(true);
  });

  it("a shortener hop into YouTube / LinkedIn stops there without asking it", async () => {
    const { f, fetch } = fakeFetcher((u) => (u.startsWith("https://bit.ly/") ? reply({ status: 301, ok: false, location: "https://youtu.be/dQw4w9WgXcQ" }) : reply({})));
    const r = await resolveOne("https://bit.ly/abc", f);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(r.finalUrl).toBe("https://youtu.be/dQw4w9WgXcQ");
    const { f: f2, fetch: fetch2 } = fakeFetcher(() => reply({}));
    await resolveOne("https://lnkd.in/abc", f2);
    expect(fetch2).not.toHaveBeenCalled();
  });

  it("a redirect into a profile or link-in-bio page stops there; a click-tracker or store host in between is followed", async () => {
    const hops: Record<string, string> = {
      "https://bit.ly/a": "https://linktr.ee/somecreator",
      "https://bit.ly/b": "https://u123.ct.sendgrid.net/ls/click?upn=x",
      "https://u123.ct.sendgrid.net/ls/click?upn=x": "https://example.com/offer",
      "https://bit.ly/c": "https://example-store.myshopify.com/discount/SHOW",
      "https://example-store.myshopify.com/discount/SHOW": "https://example.com/discount/SHOW",
    };
    const { f, fetch } = fakeFetcher((u) => (hops[u] ? reply({ status: 302, ok: false, location: hops[u] }) : reply({})));
    const a = await resolveOne("https://bit.ly/a", f);
    expect(a.finalUrl).toBe("https://linktr.ee/somecreator");
    expect(fetch).toHaveBeenCalledTimes(1);
    expect((await resolveOne("https://bit.ly/b", f)).finalDomain).toBe("example.com");
    expect((await resolveOne("https://bit.ly/c", f)).finalDomain).toBe("example.com");
    expect(isForwardingInfra("https://t.co/abc")).toBe(true);
    expect(isForwardingInfra("https://www.instagram.com/x")).toBe(false);
  });

  it("IP literals and single-label hosts are never requested", async () => {
    const { f, fetch } = fakeFetcher(() => reply({}));
    expect((await resolveOne("http://10.0.0.1/x", f)).status).toBe(STATUS_REFUSED);
    expect((await resolveOne("http://intranet/x", f)).status).toBe(STATUS_REFUSED);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("a fetcher refusal (egress guard) is a refused resolution, not a landing page", async () => {
    const { f } = fakeFetcher(() => reply({ ok: false, status: 0, blocked: "refused: private address" }));
    const r = await resolveOne("https://bit.ly/zzz", f);
    expect(r.status).toBe(STATUS_REFUSED);
    expect(r.finalUrl).toBeNull();
  });
});

describe("program pages (ing-3, di-10)", () => {
  it("integer columns get whole dollars", () => {
    expect(wholeUsd(12.5)).toBe(13);
    expect(wholeUsd(null)).toBeNull();
    expect(wholeUsd(Number.NaN)).toBeNull();
    const cols = termsToColumns({ payModel: "flat_fee", payMin: 12.5, payMax: 99.99, capPerPostUsd: 0.4, commissionPct: 12.5, status: "open" } as ProgramTerms);
    expect(cols).toMatchObject({ payMin: 13, payMax: 100, capPerPostUsd: 0, commissionPct: 12.5, status: "open" });
  });

  it("diffs compare stored units: a page still saying $12.50 is no change from the stored 13", () => {
    const terms = { payModel: "flat_fee", payMin: 12.5, payMax: 49.99, capPerPostUsd: null, commissionPct: null, status: "open" } as unknown as ProgramTerms;
    const row = { payModel: "flat_fee", payMin: 13, payMax: 50, status: "open" };
    expect(diffTerms(row, terms)).toEqual(["payMin", "payMax"]); // the raw page figures would read as a change
    expect(diffTerms(row, storedTerms(terms))).toEqual([]);
    expect(diffTerms({ ...row, payMin: 10 }, storedTerms(terms))).toEqual(["payMin"]);
  });

  it("role emails only: the whole local part must be a role word", () => {
    expect(roleEmail("Questions? partners@example.com")).toBe("partners@example.com");
    expect(roleEmail("Write to Creators@Example.com today")).toBe("creators@example.com");
    expect(roleEmail("jane.partners@example.com")).toBeNull();
    expect(roleEmail("sales-partners-jane@example.com")).toBeNull();
    expect(roleEmail("no address here")).toBeNull();
  });
});

describe("candidate sightings (ing-10)", () => {
  const s = (creatorId: number, item: string, confidence: number): Sighting => ({
    creatorId,
    platform: "podcast",
    source: "podcast_rss",
    itemExternalId: item,
    itemTitle: item,
    itemUrl: null,
    publishedAt: null,
    backfill: false,
    at: `2026-12-${String(10 + (confidence % 9)).padStart(2, "0")}T00:00:00Z`,
    cand: { domain: "example.com", brandName: null, kind: "paid", signals: [], confidence, evidence: "e", linkUrl: null, promoCode: null, disclosed: true },
  });

  it("a prolific creator never pushes the second creator out of the capped list", () => {
    const many = Array.from({ length: 30 }, (_, i) => s(1, `ep${i}`, 90));
    const merged = mergeSightings(many, [s(2, "other", 60)], 20);
    expect(merged).toHaveLength(20);
    expect(new Set(merged.map((x) => x.creatorId))).toEqual(new Set([1, 2]));
  });

  it("dedupes by creator + item", () => {
    expect(mergeSightings([s(1, "a", 70)], [s(1, "a", 80), s(1, "b", 70)], 20)).toHaveLength(2);
  });
});

describe("store merges (ing-9, store-1, di-4)", () => {
  const brand = (id: number) => ({ id, slug: `b${id}`, name: `B${id}`, domain: `b${id}.example.com`, sponsors90d: 0 }) as unknown as RowPlan["rows"][number]["brand"];
  const row = (id: number, confidence: number) => ({ brand: brand(id), confidence, cand: {} as RowPlan["rows"][number]["cand"] });
  const plan = (externalId: string, rows: RowPlan["rows"], backfill = false, url: string | null = null): RowPlan => ({ item: { externalId, title: "t", url, publishedAt: null, descHash: null }, backfill, rows });

  it("one plan per stored item key: rows unioned, best per brand, backfill only if all copies were", () => {
    const long = "x".repeat(250);
    const merged = mergePlans([plan("a", [row(1, 60)], true), plan("a", [row(1, 80), row(2, 70)], false, "https://example.com/a"), plan(long, [row(3, 60)]), plan(`${long}-tail`, [row(3, 65)])]);
    expect(merged).toHaveLength(2);
    const a = merged.find((p) => p.item.externalId === "a") as RowPlan;
    expect(a.backfill).toBe(false);
    expect(a.item.url).toBe("https://example.com/a");
    expect(a.rows.map((r) => [r.brand.id, r.confidence]).sort()).toEqual([
      [1, 80],
      [2, 70],
    ]);
    expect(merged.find((p) => p.item.externalId.startsWith("x"))?.rows[0].confidence).toBe(65);
  });

  it("items without a guid keep distinct ids when a feed reuses one link", () => {
    expect(itemId("", "https://example.com/show", "Ep 1", "Mon", true)).not.toBe(itemId("", "https://example.com/show", "Ep 2", "Tue", true));
    expect(itemId("guid-1", "https://example.com/show", "Ep 1", "Mon", true)).toBe("guid-1");
    expect(itemId("", null, "t", "d")).toBe("t|d");
    const shared = parseFeed(
      "<rss><channel><title>t</title><item><title>Issue 1</title><link>https://example.com/</link><pubDate>Mon, 14 Dec 2026 10:00:00 GMT</pubDate></item><item><title>Issue 2</title><link>https://example.com/</link><pubDate>Mon, 07 Dec 2026 10:00:00 GMT</pubDate></item></channel></rss>",
    );
    const ids = shared?.items.map((i) => i.id) ?? [];
    expect(new Set(ids).size).toBe(2);
  });

  it("a guid-less item with its own link keeps the link as its id (a title or date edit does not make it new)", () => {
    expect(itemId("", "https://example.com/ep-1", "Ep 1", "Mon")).toBe("https://example.com/ep-1");
    const xml = (title: string) =>
      `<rss><channel><title>t</title><item><title>${title}</title><link>https://example.com/ep-1</link><pubDate>Mon, 14 Dec 2026 10:00:00 GMT</pubDate></item><item><title>Ep 2</title><link>https://example.com/ep-2</link></item></channel></rss>`;
    expect(parseFeed(xml("Ep 1"))?.items[0].id).toBe("https://example.com/ep-1");
    expect(parseFeed(xml("Ep 1 (fixed typo)"))?.items[0].id).toBe("https://example.com/ep-1");
  });

  it("a repeated guid in one feed is processed once", () => {
    const it1 = { id: "g", title: "new", link: null, body: "", publishedAt: null } as unknown as FeedItem;
    const it2 = { id: "g", title: "old", link: null, body: "", publishedAt: null } as unknown as FeedItem;
    expect(uniqueItems([it1, it2]).map((i) => i.title)).toEqual(["new"]);
  });

  it("items without a link cite the creator page, else the channel link (never a non-web URL)", () => {
    expect(itemSourceUrl("https://example.com/podcast", "https://example.org/")).toBe("https://example.com/podcast");
    expect(itemSourceUrl(null, "https://example.org/")).toBe("https://example.org/");
    expect(itemSourceUrl(null, "mailto:x@example.org")).toBeNull();
  });
});

describe("sponsor sections end at editorial prose and calls for sponsors (ing-2, ing-5)", () => {
  const creator = { ownDomains: ["newsletter.example.net"], slugHints: ["examplenews"] };
  const run = (body: string) => detect({ platform: "newsletter", title: "Issue 12", body, creator });
  const conf = (r: ReturnType<typeof run>, domain: string) => r.candidates.find((c) => c.domain === domain)?.confidence ?? 0;

  it("a lead story after the sponsor block is not a sponsor (flat <p> body, no container to leave)", () => {
    const r = run(
      [
        "<p><strong>Today's sponsor</strong></p>",
        '<p>Example Co helps small teams ship faster. <a href="https://example.com/?utm_source=examplenews">Try Example Co free</a>.</p>',
        '<p>Good morning. The big story today is a new open model release that beats last year\'s frontier systems on most public benchmarks, according to the lab\'s announcement and early independent tests. <a href="https://www.example.org/news/model">Read the announcement</a>.</p>',
        '<p>Also notable: <a href="https://example.edu/paper">a new paper</a>.</p>',
      ].join(""),
    );
    expect(conf(r, "example.com")).toBeGreaterThanOrEqual(CONFIDENCE.feed);
    expect(conf(r, "example.org")).toBeLessThan(CONFIDENCE.feed);
    expect(conf(r, "example.edu")).toBeLessThan(CONFIDENCE.feed);
  });

  it("a long paragraph without links after the sponsor copy ends the section too", () => {
    const r = run(
      [
        "<p><strong>Today's sponsor</strong></p>",
        "<p>Example Co helps small teams ship faster, with less process and fewer meetings.</p>",
        "<p>In other news this week, the regulators published the long-awaited guidance on model evaluations, which most labs say they can follow without changes to their release plans or timelines.</p>",
        '<p><a href="https://www.example.org/guidance">The guidance</a></p>',
      ].join(""),
    );
    expect(conf(r, "example.org")).toBeLessThan(CONFIDENCE.feed);
  });

  it("short news items after one ad are not sponsors (flat body, no prose to end the section)", () => {
    const r = run(
      [
        "<p><strong>Today's sponsor</strong></p>",
        '<p>Example Co helps small teams ship faster with docs that write themselves. Try it free for 30 days. <a href="https://example.com/?utm_source=examplenews">Try Example Co</a></p>',
        '<p>Get started in minutes. <a href="https://example.com/signup">Sign up</a></p>',
        '<p>A lab released a new open model. <a href="https://www.example.org/news/model">Read more</a></p>',
        '<ul><li>A university published a benchmark. <a href="https://example.edu/bench">Link</a></li></ul>',
      ].join(""),
    );
    expect(conf(r, "example.com")).toBeGreaterThanOrEqual(CONFIDENCE.feed);
    expect(conf(r, "example.org")).toBeLessThan(CONFIDENCE.feed);
    expect(conf(r, "example.edu")).toBeLessThan(CONFIDENCE.feed);
  });

  it("'Our sponsors:' followed by one paragraph per sponsor keeps every sponsor in the section", () => {
    const r = run(
      [
        "<p>Our sponsors:</p>",
        '<p>Example Co, the docs platform product teams rely on every day. Get 20% off your first year when you sign up at the link below. <a href="https://example.com/examplenews">example.com/examplenews</a></p>',
        '<p>Example Bank, the business bank built for startups that want to move faster and keep more of their money working for them all year. <a href="https://examplebank.com/examplenews">examplebank.com/examplenews</a></p>',
      ].join(""),
    );
    expect(conf(r, "example.com")).toBeGreaterThanOrEqual(CONFIDENCE.public);
    expect(conf(r, "examplebank.com")).toBeGreaterThanOrEqual(CONFIDENCE.public);
  });

  it("sponsor copy ahead of a call for sponsors in the same block is kept; the marketplace link is not", () => {
    const r = run(
      [
        "<p><strong>Sponsors</strong></p>",
        '<p>Example Co: the fastest way to ship. <a href="https://example.com/examplenews">example.com/examplenews</a> Want to sponsor this newsletter? <a href="https://example.org/examplenews">Book a slot</a></p>',
      ].join(""),
    );
    expect(conf(r, "example.com")).toBeGreaterThanOrEqual(CONFIDENCE.feed);
    expect(conf(r, "example.org")).toBeLessThan(CONFIDENCE.feed);
  });

  it("'Want to sponsor this newsletter?' links are never sponsors", () => {
    const r = run(
      [
        "<p><strong>Sponsors</strong></p>",
        '<p>Example Co: the fastest way to ship. <a href="https://example.com/examplenews">example.com/examplenews</a></p>',
        '<p>Want to sponsor this newsletter? <a href="https://example.org/examplenews">Book a slot</a></p>',
      ].join(""),
    );
    expect(conf(r, "example.com")).toBeGreaterThanOrEqual(CONFIDENCE.feed);
    expect(conf(r, "example.org")).toBeLessThan(CONFIDENCE.feed);
    expect(isSolicitation("Interested in sponsoring? Email us")).toBe(true);
    expect(isSolicitation("Please support the companies who sponsor this show")).toBe(false);
    for (const d of ["passionfroot.me", "advertisecast.com", "sparkloop.app", "gumball.fm", "podcorn.com", "paved.com"]) expect(isInfraDomain(d), d).toBe(true);
  });
});

describe("ATS boards (ing-11)", () => {
  it("ownership: postings on the brand's domain, or a provider-hosted board under the exact domain label", () => {
    const gh = parseJobs("greenhouse", fx("ats/greenhouse-squarespace.json"))!;
    expect(boardOwnership("greenhouse", "squarespace", gh, "squarespace.com")).toBe("verified");
    // The same board guessed for another brand is someone else's: its postings live on squarespace.com.
    expect(boardOwnership("greenhouse", "squarespace", gh, "squarespace.io")).toBe("foreign");
    const lv = parseJobs("lever", fx("ats/lever-wealthfront.json"))!;
    expect(boardOwnership("lever", "wealthfront", lv, "wealthfront.com")).toBe("plausible");
    const ab = parseJobs("ashby", fx("ats/ashby-elevenlabs.json"))!;
    expect(boardOwnership("ashby", "ElevenLabs", ab, "elevenlabs.io")).toBe("plausible");
    // A slug-only guess (token ≠ domain label) on a provider-hosted board proves nothing.
    expect(boardOwnership("ashby", "eleven-labs-inc", ab, "elevenlabs.io")).toBe("foreign");
  });

  it("only 404 / 410 is a miss; 5xx, 429, timeouts and refusals are transient", () => {
    expect(isBoardMiss(404)).toBe(true);
    expect(isBoardMiss(410)).toBe(true);
    for (const s of [0, 429, 500, 503]) expect(isBoardMiss(s)).toBe(false);
  });
});

describe("Content Rewards status (ing-14)", () => {
  it("never infers open; an exhausted budget is closed", () => {
    expect(campaignStatus(null, 120)).toBe("unknown");
    expect(campaignStatus("Coming soon", 120)).toBe("unknown");
    expect(campaignStatus("Accepting submissions", 120)).toBe("open");
    expect(campaignStatus("Accepting submissions", 0)).toBe("closed");
    expect(campaignStatus("Ended", null)).toBe("closed");
  });

  it("a campaign stored while unknown is announced once it is confirmed open", () => {
    expect(announceCampaign(null, "open")).toBe(true);
    expect(announceCampaign(null, "unknown")).toBe(false);
    expect(announceCampaign("unknown", "open")).toBe(true);
    expect(announceCampaign("open", "open")).toBe(false);
    expect(announceCampaign("closed", "open")).toBe(false);
  });

  it("an unknown reading keeps the last confirmed status; new campaigns start unknown", () => {
    expect(nextCampaignStatus("unknown", "closed")).toBe("closed");
    expect(nextCampaignStatus("unknown", undefined)).toBe("unknown");
    expect(nextCampaignStatus("open", "closed")).toBe("open");
  });
});
