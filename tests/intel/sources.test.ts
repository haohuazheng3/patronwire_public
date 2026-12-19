/** Pure parsers of the source stages, on real trimmed responses (fetched 2026-12-19). */
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { dubTerms, parseDubDetail, parseDubList } from "@/lib/intel/sources/dub";
import { campaignBrandNames, parseCampaign, parseSitemap } from "@/lib/intel/sources/contentRewards";
import { boardUrl, isHiringForCreators, parseJobs, tokenFor } from "@/lib/intel/sources/ats";
import { channelFromTopic, hubSecret, parseNotification, topicFor, verifyHubSignature } from "@/lib/intel/sources/youtube";
import { canFetchProgramUrl } from "@/lib/intel/sources/programs";

const fx = (p: string) => readFileSync(`tests/intel/fixtures/${p}`, "utf8");

describe("Dub marketplace markdown", () => {
  it("parses the list with partner rewards", () => {
    const list = parseDubList(fx("dub/all.md.txt"));
    expect(list).toHaveLength(8);
    expect(list[0]).toMatchObject({ name: "Viktor.com", slug: "viktor", mdUrl: "https://dub.co/marketplace/viktor.md" });
    expect(list.map((l) => l.slug)).toContain("granola");
  });

  it("keeps partner rewards and ignores customer discounts", () => {
    const beehiiv = parseDubList(fx("dub/all.md.txt")).find((l) => l.slug === "beehiiv")!;
    const t = dubTerms(beehiiv.rewards.split(/;\s*/));
    expect(t).toMatchObject({ payModel: "rev_share", commissionPct: 50, commissionMonths: 12 });
    expect(t.summary).not.toMatch(/New users/);
  });

  it("parses a program page", () => {
    const d = parseDubDetail(fx("dub/granola.md.txt"));
    expect(d).toEqual({ name: "Granola", website: "https://www.granola.ai/", categories: ["AI", "Productivity"], applyUrl: "https://partners.dub.co/granola/apply", rewards: ["Earn $20 per lead"] });
    expect(dubTerms(d.rewards)).toMatchObject({ payModel: "cpl", cpaUsd: 20, commissionPct: null });
  });
});

describe("Content Rewards", () => {
  it("reads the campaign sitemap", () => {
    const sm = parseSitemap(fx("contentrewards-sitemap.xml"));
    expect(Object.keys(sm)).toHaveLength(4);
    expect(sm["https://contentrewards.com/c/campaigns/0108f167-0f25-4f82-905a-6dae2e4406ba"]).toBe("2026-12-18T09:56:02.271Z");
  });

  it("reads a campaign page: CPM range, budget left, platforms, status", () => {
    const c = parseCampaign(fx("contentrewards-campaign.html"), "https://contentrewards.com/c/campaigns/x")!;
    expect(c).toMatchObject({ provider: "Clipping Capital", cpmMin: 1.5, cpmMax: 2, budgetTotal: 500, budgetLeft: 325.09, minPayout: 3, maxPayout: 200, status: "open" });
    expect(c.platforms).toEqual(["instagram", "youtube", "x"]);
    expect(campaignBrandNames(c)).toContain("clippingcapital");
  });
});

describe("ATS boards", () => {
  it("parses Greenhouse, Lever and Ashby responses", () => {
    const gh = parseJobs("greenhouse", fx("ats/greenhouse-squarespace.json"))!;
    expect(gh[0]).toMatchObject({ id: "8232378", title: "Senior Media Strategist, Creator & Affiliate", location: "New York City" });
    expect(gh[0].publishedAt?.toISOString()).toBe("2026-10-29T18:10:25.000Z");
    const lv = parseJobs("lever", fx("ats/lever-wealthfront.json"))!;
    expect(lv[0]).toMatchObject({ title: "Senior Marketing Manager - Affiliate & Strategic Partnerships", team: "Marketing" });
    const ab = parseJobs("ashby", fx("ats/ashby-elevenlabs.json"))!;
    expect(ab).toHaveLength(3);
    expect(parseJobs("greenhouse", "<html>not json</html>")).toBeNull();
    expect(parseJobs("lever", '{"ok":false}')).toBeNull();
  });

  it("only creator-facing roles count as hiring signals", () => {
    const all = [
      ...parseJobs("greenhouse", fx("ats/greenhouse-squarespace.json"))!,
      ...parseJobs("lever", fx("ats/lever-wealthfront.json"))!,
      ...parseJobs("ashby", fx("ats/ashby-elevenlabs.json"))!,
    ];
    expect(all.filter(isHiringForCreators).map((j) => j.title)).toEqual(["Senior Media Strategist, Creator & Affiliate", "Senior Marketing Manager - Affiliate & Strategic Partnerships"]);
    expect(isHiringForCreators({ title: "Public Sector Partnerships Lead - France", team: null })).toBe(false);
    expect(isHiringForCreators({ title: "Influencer Manager, Performance Marketing", team: null })).toBe(true);
  });

  it("builds board URLs and token guesses", () => {
    expect(boardUrl("greenhouse", "squarespace")).toBe("https://boards-api.greenhouse.io/v1/boards/squarespace/jobs");
    expect(boardUrl("lever", "wealthfront")).toBe("https://api.lever.co/v0/postings/wealthfront?mode=json");
    expect(boardUrl("ashby", "ElevenLabs")).toBe("https://api.ashbyhq.com/posting-api/job-board/ElevenLabs");
    expect(tokenFor("wisprflow.ai", "wispr-flow")).toEqual(["wisprflow", "wispr-flow"]);
  });
});

describe("program fetch guard", () => {
  it("never fetches PartnerStack, Impact or LinkedIn", () => {
    expect(canFetchProgramUrl("https://dash.partnerstack.com/application?company=kit")).toBe(false);
    expect(canFetchProgramUrl("https://app.impact.com/campaign-promo-signup/Wix.brand")).toBe(false);
    expect(canFetchProgramUrl("https://www.linkedin.com/company/x")).toBe(false);
    expect(canFetchProgramUrl("https://kit.com/affiliate")).toBe(true);
    expect(canFetchProgramUrl("not a url")).toBe(false);
  });
});

describe("YouTube WebSub", () => {
  const channel = "UC_x5XG1OV2P6uZZ5FSM9Ttw"; // Google for Developers (the channel used in Google's API docs)

  it("maps topics to channels and rejects anything else", () => {
    expect(channelFromTopic(topicFor(channel))).toBe(channel);
    expect(channelFromTopic("https://www.youtube.com/xml/feeds/videos.xml?channel_id=bad")).toBeNull();
    expect(channelFromTopic("https://evil.example/xml/feeds/videos.xml?channel_id=" + channel)).toBeNull();
  });

  it("verifies X-Hub-Signature with the per-channel secret", () => {
    const secret = hubSecret(channel, "test-master-secret");
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    expect(hubSecret("UCanotherchannelid0000000", "test-master-secret")).not.toBe(secret);
    const body = "<feed/>";
    const sig1 = createHmac("sha1", secret).update(body).digest("hex");
    expect(verifyHubSignature(body, `sha1=${sig1}`, secret)).toBe(true);
    expect(verifyHubSignature(body + " ", `sha1=${sig1}`, secret)).toBe(false);
    expect(verifyHubSignature(body, `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`, secret)).toBe(true);
    expect(verifyHubSignature(body, null, secret)).toBe(false);
    expect(verifyHubSignature(body, "md5=abc", secret)).toBe(false);
  });

  it("parses a notification (format from Google's push-notification guide) and skips deleted entries", () => {
    const xml = `<feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns="http://www.w3.org/2005/Atom">
  <link rel="hub" href="https://pubsubhubbub.appspot.com"/>
  <link rel="self" href="https://www.youtube.com/xml/feeds/videos.xml?channel_id=${channel}"/>
  <title>YouTube video feed</title>
  <updated>2026-12-19T10:00:00+00:00</updated>
  <entry>
    <id>yt:video:dQw4w9WgXcQ</id>
    <yt:videoId>dQw4w9WgXcQ</yt:videoId>
    <yt:channelId>${channel}</yt:channelId>
    <title>Video title</title>
    <published>2026-12-19T09:00:00+00:00</published>
  </entry>
</feed>`;
    expect(parseNotification(xml)).toEqual([{ videoId: "dQw4w9WgXcQ", channelId: channel }]);
    const deleted = `<feed xmlns:at="http://purl.org/atompub/tombstones/1.0"><at:deleted-entry ref="yt:video:dQw4w9WgXcQ" when="2026-12-19T10:00:00+00:00"/></feed>`;
    expect(parseNotification(deleted)).toEqual([]);
  });
});
