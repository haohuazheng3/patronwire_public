import { describe, expect, it } from "vitest";
import { rfc822, rssXml, sitemapIndexXml, urlsetXml, xmlEscape } from "@/lib/public/xml";

describe("xml", () => {
  it("escapes markup and strips forbidden characters", () => {
    expect(xmlEscape(`<a href="x">Tom & Jerry's</a>\u0001`)).toBe("&lt;a href=&quot;x&quot;&gt;Tom &amp; Jerry&apos;s&lt;/a&gt;");
  });

  it("formats RSS dates", () => {
    expect(rfc822("2026-12-01")).toBe("Tue, 01 Dec 2026 00:00:00 GMT");
  });

  it("builds an RSS feed with a self link", () => {
    const xml = rssXml({ title: "T & U", link: "https://x.example/blog", description: "D", self: "https://x.example/blog/rss.xml" }, [
      { title: "Post <1>", link: "https://x.example/blog/a/b", description: "Desc", pubDate: "2026-12-01", category: "Cat" },
    ]);
    expect(xml).toContain("<title>T &amp; U</title>");
    expect(xml).toContain("<title>Post &lt;1&gt;</title>");
    expect(xml).toContain('rel="self"');
    expect(xml).toContain("<lastBuildDate>");
  });

  it("builds an empty but valid feed", () => {
    const xml = rssXml({ title: "T", link: "l", description: "d", self: "s" }, []);
    expect(xml).not.toContain("<item>");
    expect(xml).toContain("</channel>");
  });

  it("builds urlsets and indexes", () => {
    expect(urlsetXml([{ loc: "https://x.example/a", lastmod: "2026-12-01" }, { loc: "https://x.example/b" }])).toContain("<lastmod>2026-12-01</lastmod>");
    expect(urlsetXml([])).toContain("<urlset");
    expect(sitemapIndexXml([{ loc: "https://x.example/sitemaps/pages.xml" }])).toContain("<sitemap>");
  });
});
