/** Tiny XML helpers for the RSS feed and sitemaps (pure; tested). */

export function xmlEscape(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
    // Characters XML 1.0 forbids.
     
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "");
}

/** RFC 822 date for RSS from YYYY-MM-DD or ISO. */
export function rfc822(d: string): string {
  const t = Date.parse(d.length === 10 ? `${d}T00:00:00Z` : d);
  return new Date(Number.isNaN(t) ? 0 : t).toUTCString();
}

export interface RssItem {
  title: string;
  link: string;
  description: string;
  pubDate: string;
  category?: string;
}

export function rssXml(channel: { title: string; link: string; description: string; self: string }, items: RssItem[]): string {
  const body = items
    .map(
      (i) =>
        `    <item>\n      <title>${xmlEscape(i.title)}</title>\n      <link>${xmlEscape(i.link)}</link>\n      <guid isPermaLink="true">${xmlEscape(i.link)}</guid>\n      <description>${xmlEscape(i.description)}</description>\n      <pubDate>${rfc822(i.pubDate)}</pubDate>${i.category ? `\n      <category>${xmlEscape(i.category)}</category>` : ""}\n    </item>`,
    )
    .join("\n");
  const last = items[0] ? `\n    <lastBuildDate>${rfc822(items[0].pubDate)}</lastBuildDate>` : "";
  return `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">\n  <channel>\n    <title>${xmlEscape(channel.title)}</title>\n    <link>${xmlEscape(channel.link)}</link>\n    <description>${xmlEscape(channel.description)}</description>\n    <language>en</language>\n    <atom:link href="${xmlEscape(channel.self)}" rel="self" type="application/rss+xml" />${last}\n${body}${body ? "\n" : ""}  </channel>\n</rss>\n`;
}

export interface UrlEntry {
  loc: string;
  lastmod?: string | null;
}

export function urlsetXml(entries: UrlEntry[]): string {
  const body = entries.map((e) => `  <url>\n    <loc>${xmlEscape(e.loc)}</loc>${e.lastmod ? `\n    <lastmod>${xmlEscape(e.lastmod)}</lastmod>` : ""}\n  </url>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}${body ? "\n" : ""}</urlset>\n`;
}

export function sitemapIndexXml(entries: UrlEntry[]): string {
  const body = entries.map((e) => `  <sitemap>\n    <loc>${xmlEscape(e.loc)}</loc>${e.lastmod ? `\n    <lastmod>${xmlEscape(e.lastmod)}</lastmod>` : ""}\n  </sitemap>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}${body ? "\n" : ""}</sitemapindex>\n`;
}
