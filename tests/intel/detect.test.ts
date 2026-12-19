/**
 * Detector precision tests on REAL feed excerpts (tests/intel/fixtures/*.xml, fetched 2026-12-19, trimmed to a few
 * items). Each test pins both what must be found and what must not be (editorial links in the same item).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { detect, nameMatchesDomain, type DetectResult } from "@/lib/intel/detect";
import { parseFeed, type FeedItem } from "@/lib/intel/feed";
import { CONFIDENCE } from "@/lib/intel/taxonomy";
import { templateLines } from "@/lib/intel/text";

const FIX = join(__dirname, "fixtures");

function items(file: string): FeedItem[] {
  const feed = parseFeed(readFileSync(join(FIX, file), "utf8"));
  if (!feed) throw new Error(`unparseable fixture ${file}`);
  return feed.items;
}

function run(item: FeedItem, own: string[], hints: string[], platform: "podcast" | "newsletter" = "newsletter", resolved?: Map<string, string>): DetectResult {
  return detect({ platform, title: item.title, body: item.body, itemLink: item.link, creator: { ownDomains: own, slugHints: hints }, resolved });
}

/** Domains stored (≥ CONFIDENCE.feed). */
function stored(r: DetectResult): string[] {
  return r.candidates.filter((c) => c.confidence >= CONFIDENCE.feed && c.domain).map((c) => c.domain as string).sort();
}

function cand(r: DetectResult, domain: string) {
  const c = r.candidates.find((x) => x.domain === domain);
  if (!c) throw new Error(`no candidate for ${domain}: ${r.candidates.map((x) => x.key).join(", ")}`);
  return c;
}

describe("podcast notes", () => {
  it("Lex Fridman: SPONSORS block with redirect hrefs and the real URL as anchor text", () => {
    const [ep506] = items("lex-fridman.rss.xml");
    const r = run(ep506, ["lexfridman.com"], ["lex", "lexfridman"], "podcast");
    expect(stored(r)).toEqual(["crosby.ai", "drinklmnt.com", "fin.ai", "perplexity.ai", "shop.md", "wisprflow.ai"]);
    const crosby = cand(r, "crosby.ai");
    expect(crosby.brandName).toBe("Crosby");
    expect(crosby.linkUrl).toBe("https://crosby.ai/lex");
    expect(crosby.kind).toBe("paid");
    expect(crosby.signals).toEqual(expect.arrayContaining(["header_block", "vanity_path", "name_match"]));
    expect(crosby.confidence).toBeGreaterThanOrEqual(CONFIDENCE.public);
    // Reference links in the same notes are not sponsors.
    for (const d of ["ai-2027.com", "aifutures.org"]) expect(cand(r, d).confidence).toBeLessThan(CONFIDENCE.feed);
    for (const c of r.candidates) expect(c.evidence.length).toBeLessThanOrEqual(280);
  });

  it("Huberman Lab: plain-text sponsor list + chapter markers + DAI marker", () => {
    const [ep1, ep2] = items("huberman-lab.rss.xml");
    const r1 = run(ep1, ["hubermanlab.com"], ["huberman", "hubermanlab"], "podcast");
    expect(r1.dai).toBe(true);
    expect(stored(r1)).toEqual(["drinkag1.com", "fromourplace.com", "roka.com"]);
    expect(cand(r1, "roka.com").signals).toContain("chapter");
    expect(cand(r1, "fromourplace.com").brandName).toBe("Our Place");
    const r2 = run(ep2, ["hubermanlab.com"], ["huberman"], "podcast");
    expect(stored(r2)).toEqual(["drinkag1.com", "fromourplace.com", "functionhealth.com", "hellolingo.com", "joovv.com"]);
    expect(cand(r2, "hellolingo.com").brandName).toBe("Lingo");
  });
});

describe("newsletters", () => {
  it("Lenny's Newsletter: 'Brought to you by' callout; a call for feedback has no sponsors", () => {
    const [feedback, ep] = items("lennys-newsletter.rss.xml");
    expect(stored(run(feedback, ["lennysnewsletter.com"], ["lenny"]))).toEqual([]);
    const r = run(ep, ["lennysnewsletter.com", "lennyrachitsky.com"], ["lenny", "lennys"]);
    expect(stored(r)).toEqual(["getdx.com", "workos.com"]);
    expect(cand(r, "getdx.com").signals).toContain("utm_paid");
    expect(cand(r, "getdx.com").brandName).toBe("DX");
    // Guest and reference links after the callout stay out.
    expect(cand(r, "melvin.app").confidence).toBeLessThan(CONFIDENCE.feed);
  });

  it("Big Technology: 'A MESSAGE FROM OUR SPONSOR' block and an inline 'sponsored by' line", () => {
    const [guide, search, hackers] = items("big-technology.rss.xml");
    expect(stored(run(guide, ["bigtechnology.com"], ["bigtechnology"]))).toEqual([]);
    const rs = run(search, ["bigtechnology.com"], ["bigtechnology"]);
    expect(stored(rs)).toEqual(["workos.com"]);
    expect(cand(rs, "workos.com").brandName).toBe("WorkOS");
    const rh = run(hackers, ["bigtechnology.com"], ["bigtechnology"]);
    expect(stored(rh)).toEqual(["horizon3.ai"]);
    expect(cand(rh, "horizon3.ai").confidence).toBeGreaterThanOrEqual(CONFIDENCE.public);
  });

  it("JavaScript Weekly (Cooperpress): trailing 'Name sponsor' labels, host hints over /link/ redirects", () => {
    const [issue] = items("javascript-weekly.rss.xml");
    const r = run(issue, ["javascriptweekly.com", "cooperpress.com"], ["jsweekly", "javascriptweekly"]);
    expect(stored(r)).toEqual(["clickhouse.com", "meticulous.ai", "trigger.dev"]);
    // The Trigger.dev headline points at an agency tracker (title="fandf.co"): resolve it rather than credit the agency.
    const toResolve = r.candidates.filter((c) => c.needsResolve).map((c) => c.rawUrl);
    expect(toResolve).toEqual(["https://javascriptweekly.com/link/194312/rss"]);
    expect(r.candidates.find((c) => c.domain === "fandf.co")).toBeUndefined();
  });

  it("SRE Weekly: the sponsor container ends the section before the curated links", () => {
    const [issue] = items("sre-weekly.rss.xml");
    const r = run(issue, ["sreweekly.com"], ["sreweekly"]);
    expect(stored(r)).toEqual(["incident.io"]);
    expect(cand(r, "incident.io").brandName).toBe("incident.io");
    for (const d of ["honeycomb.io", "aphyr.com", "launchdarkly.com"]) expect(r.candidates.find((c) => c.domain === d)?.confidence ?? 0).toBeLessThan(CONFIDENCE.feed);
  });

  it("Daring Fireball: podcast 'Sponsored by:' list, '[Sponsor]' posts use the item link, editorial posts are clean", () => {
    const [talkShow, review, workos, copilot] = items("daring-fireball.atom.xml");
    const own = ["daringfireball.net", "df4.us"];
    const hints = ["daringfireball", "talkshow", "daring"];
    const rt = run(talkShow, own, hints, "podcast");
    expect(stored(rt)).toEqual(["coaxtheapp.com", "factormeals.com"]);
    expect(cand(rt, "factormeals.com").promoCode).toBe("TALKSHOW50OFF");
    expect(stored(run(review, own, hints))).toEqual([]);
    const rw = run(workos, own, hints);
    expect(rw.candidates.find((c) => c.brandName === "WorkOS")?.confidence ?? 0).toBeGreaterThanOrEqual(CONFIDENCE.public);
    const rc = run(copilot, own, hints);
    expect(stored(rc)).toEqual(["copilot.money"]);
    expect(cand(rc, "copilot.money").promoCode).toBe("DARING");
    expect(cand(rc, "copilot.money").signals).toContain("title_tag");
  });

  it("Six Colors: '(Sponsor)' post titles", () => {
    const [sponsor, ...editorial] = items("six-colors.rss.xml");
    const r = run(sponsor, ["sixcolors.com"], ["sixcolors", "sixcol"]);
    expect(stored(r)).toEqual(["obscura.com"]);
    expect(r.candidates.filter((c) => c.needsResolve)).toEqual([]);
    for (const it2 of editorial) expect(stored(run(it2, ["sixcolors.com"], ["sixcolors"]))).toEqual([]);
  });

  it("Platformer (Ghost): '?ref=' on every link and 'in partnership with' in prose are not sponsor signals", () => {
    for (const it2 of items("platformer.rss.xml")) expect(stored(run(it2, ["platformer.news"], ["platformer"]))).toEqual([]);
  });

  it("Exponential View: paid-email UTM", () => {
    const [issue] = items("exponential-view.rss.xml");
    const r = run(issue, ["exponentialview.co"], ["exponentialview", "azeem"]);
    expect(stored(r)).toEqual(["bain.com"]);
    expect(cand(r, "bain.com").signals).toContain("utm_paid");
  });

  it("MKT1: multi-sponsor disclosure sentence, shortener queued for one resolution", () => {
    const [issue] = items("mkt1.rss.xml");
    const r = run(issue, ["mkt1.co"], ["mkt1"]);
    expect(stored(r)).toEqual(expect.arrayContaining(["airtable.com", "attio.com", "mutinyhq.com", "softr.io", "tryprofound.com"]));
    const bitly = r.candidates.find((c) => c.rawUrl === "https://bit.ly/4fXGjF6");
    expect(bitly?.needsResolve).toBe(true);
    expect(bitly?.brandName).toBe("Zapier");
    // After resolution the same link is credited to the resolved domain.
    const r2 = run(issue, ["mkt1.co"], ["mkt1"], "newsletter", new Map([["https://bit.ly/4fXGjF6", "https://zapier.com/mcp?utm_source=mkt1"]]));
    expect(cand(r2, "zapier.com").confidence).toBeGreaterThanOrEqual(CONFIDENCE.feed);
    expect(cand(r2, "zapier.com").brandName).toBe("Zapier");
  });

  it("Ben's Bites: '[sponsored]' tag and paid-media UTM", () => {
    const [issue] = items("bens-bites.rss.xml");
    const r = run(issue, ["bensbites.com"], ["bensbites"]);
    expect(stored(r)).toEqual(expect.arrayContaining(["parallel.ai", "speechmatics.com"]));
    expect(cand(r, "speechmatics.com").signals).toContain("utm_paid");
  });
});

describe("template lines and helpers", () => {
  it("lines repeated across items are flagged and penalised", () => {
    const eps = items("lex-fridman.rss.xml");
    const perItem = eps.map((e) => run(e, ["lexfridman.com"], ["lex"], "podcast").lines);
    const tpl = templateLines(perItem, 3);
    expect(tpl.size).toBeGreaterThan(0);
    const plain = run(eps[0], ["lexfridman.com"], ["lex"], "podcast");
    const withTpl = detect({ platform: "podcast", title: eps[0].title, body: eps[0].body, creator: { ownDomains: ["lexfridman.com"], slugHints: ["lex"], templateLines: tpl } });
    const p1 = cand(plain, "perplexity.ai").confidence;
    const p2 = cand(withTpl, "perplexity.ai");
    expect(p2.signals).toContain("template");
    expect(p2.confidence).toBeLessThan(p1);
  });

  it("names match their domains", () => {
    expect(nameMatchesDomain("Our Place", "fromourplace.com")).toBe(true);
    expect(nameMatchesDomain("AG1", "drinkag1.com")).toBe(true);
    expect(nameMatchesDomain("DX", "getdx.com")).toBe(true);
    expect(nameMatchesDomain("Lingo", "hellolingo.com")).toBe(true);
    expect(nameMatchesDomain("Notion", "shopify.com")).toBe(false);
    expect(nameMatchesDomain("AI", "fin.ai")).toBe(false);
  });

  it("a sponsorship solicitation is not a sponsor", () => {
    const r = detect({
      platform: "newsletter",
      title: "Weekly notes",
      body: "<p>Interested in sponsoring? Email <a href='mailto:partnerships@example.org'>us</a> or see <a href='https://www.notion.so/Advertising-471e6f2b0ec84d14b1b87e8b0863f4cf'>Sponsor a newsletter</a></p>",
      creator: { ownDomains: [], slugHints: [] },
    });
    expect(r.candidates.filter((c) => c.confidence >= CONFIDENCE.feed)).toEqual([]);
  });
});
