/**
 * RSS 2.0 / Atom / RDF parsing (fast-xml-parser) into one small shape. Only what detection and evidence need:
 * id, title, link, date, body HTML, enclosure. Truncated feeds (size cap) are repaired at the last complete item
 * (feeds list newest first, so the tail we drop is the oldest history). Each body is capped at MAX_ITEM_BODY
 * characters before anything tokenizes or scans it (bounded work per item, whatever a feed sends). Pure module.
 */
import { XMLParser } from "fast-xml-parser";
import { sha1, stripTags } from "./text";

/** Characters of an item body kept for detection (sponsor blocks sit well inside this; whole-transcript bodies don't). */
export const MAX_ITEM_BODY = 64 * 1024;

export interface FeedItem {
  /** guid / id; without one, the link (link + title + date when several items share it — see itemId). Long ids
   *  are hashed (≤ 200 chars stored). */
  id: string;
  title: string;
  link: string | null;
  publishedAt: Date | null;
  /** Best body: content:encoded > content > description > itunes:summary (HTML or text). */
  body: string;
  enclosureUrl: string | null;
  categories: string[];
}

export interface ParsedFeed {
  kind: "rss" | "atom" | "rdf";
  title: string;
  link: string | null;
  description: string | null;
  imageUrl: string | null;
  author: string | null;
  language: string | null;
  categories: string[];
  newFeedUrl: string | null;
  items: FeedItem[];
}

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  textNodeName: "#text",
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
  processEntities: true,
  htmlEntities: true,
  isArray: (name) => ["item", "entry", "category", "itunes:category", "link", "atom:link", "enclosure", "media:content"].includes(name),
});

type Node = Record<string, unknown>;

function text(v: unknown): string {
  if (v == null) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v)) return text(v[0]);
  if (typeof v === "object") {
    const o = v as Node;
    if ("#text" in o) return text(o["#text"]);
    if ("__cdata" in o) return text(o.__cdata);
  }
  return "";
}

function attr(v: unknown, name: string): string {
  if (!v || typeof v !== "object") return "";
  const o = (Array.isArray(v) ? v[0] : v) as Node;
  return text(o?.[`@_${name}`]);
}

function parseDate(raw: string): Date | null {
  // Dates are short; a capped string keeps the fallback regex below linear on hostile input.
  const s = raw.trim().slice(0, 100);
  if (!s) return null;
  let t = Date.parse(s);
  if (!Number.isFinite(t)) t = Date.parse(s.replace(/\s+(?:[A-Z]{2,4})$/, " GMT").replace(/^\w{3},\s*/, ""));
  if (!Number.isFinite(t)) return null;
  const d = new Date(t);
  // Clamp future-dated items (scheduled posts, broken clocks) to "now".
  return d.getTime() > Date.now() + 2 * 86400_000 ? new Date() : d;
}

/** Cut a truncated feed after its last complete item and close the document. */
export function repairTruncatedFeed(xml: string): string {
  const lastItem = Math.max(xml.lastIndexOf("</item>"), xml.lastIndexOf("</entry>"));
  if (lastItem < 0) return xml;
  const isAtom = xml.lastIndexOf("</entry>") > xml.lastIndexOf("</item>");
  const head = xml.slice(0, lastItem + (isAtom ? 8 : 7));
  if (isAtom) return `${head}</feed>`;
  if (/<rdf:RDF/i.test(xml.slice(0, 2000))) return `${head}</rdf:RDF>`;
  return `${head}</channel></rss>`;
}

/**
 * Stable item id: the guid; without one, the link (as before: an edited title or date keeps the id), except when the
 * feed gives the same link to several guid-less items (a newsletter linking every issue to its home page) — then
 * link + title + date, so those items stay distinct.
 */
export function itemId(raw: string, link: string | null, title: string, date: string, linkShared = false): string {
  const base = raw || (link ? (linkShared ? `${link}|${title}|${date}` : link) : `${title}|${date}`);
  return base.length > 200 ? sha1(base) : base;
}

/** Links carried by more than one guid-less item of a feed. */
export function sharedLinks(entries: { guid: string; link: string | null }[]): Set<string> {
  const seen = new Set<string>();
  const shared = new Set<string>();
  for (const e of entries) {
    if (e.guid || !e.link) continue;
    if (seen.has(e.link)) shared.add(e.link);
    seen.add(e.link);
  }
  return shared;
}

const capBody = (s: string) => (s.length > MAX_ITEM_BODY ? s.slice(0, MAX_ITEM_BODY) : s);

export function parseFeed(xml: string, opts: { truncated?: boolean } = {}): ParsedFeed | null {
  const src = opts.truncated ? repairTruncatedFeed(xml) : xml;
  let doc: Node;
  try {
    doc = parser.parse(src) as Node;
  } catch {
    if (opts.truncated) return null;
    try {
      doc = parser.parse(repairTruncatedFeed(xml)) as Node;
    } catch {
      return null;
    }
  }
  const rss = doc.rss as Node | undefined;
  const atom = doc.feed as Node | undefined;
  const rdf = doc["rdf:RDF"] as Node | undefined;
  if (rss || rdf) {
    const ch = ((rss?.channel ?? rdf?.channel) as Node | undefined) ?? {};
    const rawItems = ((rss ? ch.item : rdf?.item) as Node[] | undefined) ?? [];
    const cats = new Set<string>();
    for (const c of (ch["itunes:category"] as Node[] | undefined) ?? []) {
      const t = attr(c, "text");
      if (t) cats.add(t);
      const sub = c["itunes:category"] as Node[] | undefined;
      for (const s of sub ?? []) {
        const st = attr(s, "text");
        if (st) cats.add(st);
      }
    }
    const rssLink = (it: Node): string | null => (text(it.link) || attr(it.link, "href")).trim() || null;
    const shared = sharedLinks(rawItems.map((it) => ({ guid: text(it.guid).trim(), link: rssLink(it) })));
    const items: FeedItem[] = rawItems.map((it) => {
      const title = stripTags(text(it.title));
      const link = rssLink(it);
      const dateStr = text(it.pubDate) || text(it["dc:date"]) || text(it.published) || text(it.updated);
      const body = capBody(text(it["content:encoded"]) || text(it.content) || text(it.description) || text(it["itunes:summary"]) || "");
      const guid = text(it.guid);
      return {
        id: itemId(guid.trim(), link, title, dateStr, !!link && shared.has(link)),
        title: title || "(untitled)",
        link,
        publishedAt: parseDate(dateStr),
        body,
        enclosureUrl: attr(it.enclosure, "url") || null,
        categories: ((it.category as unknown[] | undefined) ?? []).map((c) => text(c)).filter(Boolean).slice(0, 10),
      };
    });
    return {
      kind: rss ? "rss" : "rdf",
      title: stripTags(text(ch.title)),
      link: text(ch.link) || attr(ch.link, "href") || null,
      description: stripTags(text(ch.description) || text(ch["itunes:summary"])).slice(0, 500) || null,
      imageUrl: attr(ch["itunes:image"], "href") || text((ch.image as Node | undefined)?.url) || null,
      author: stripTags(text(ch["itunes:author"]) || text(ch["dc:creator"]) || text(ch.managingEditor)) || null,
      language: text(ch.language) || null,
      categories: [...cats],
      newFeedUrl: text(ch["itunes:new-feed-url"]) || null,
      items,
    };
  }
  if (atom) {
    const links = (atom.link as Node[] | undefined) ?? [];
    const alt = links.find((l) => !attr(l, "rel") || attr(l, "rel") === "alternate");
    const entries = (atom.entry as Node[] | undefined) ?? [];
    const atomLink = (e: Node): string | null => {
      const el = (e.link as Node[] | undefined) ?? [];
      const a = el.find((l) => !attr(l, "rel") || attr(l, "rel") === "alternate") ?? el[0];
      return a ? attr(a, "href") || null : null;
    };
    const shared = sharedLinks(entries.map((e) => ({ guid: text(e.id).trim(), link: atomLink(e) })));
    const items: FeedItem[] = entries.map((e) => {
      const el = (e.link as Node[] | undefined) ?? [];
      const link = atomLink(e);
      const title = stripTags(text(e.title));
      const dateStr = text(e.published) || text(e.updated);
      return {
        id: itemId(text(e.id).trim(), link, title, dateStr, !!link && shared.has(link)),
        title: title || "(untitled)",
        link,
        publishedAt: parseDate(dateStr),
        body: capBody(text(e.content) || text(e.summary) || ""),
        enclosureUrl: el.find((l) => attr(l, "rel") === "enclosure") ? attr(el.find((l) => attr(l, "rel") === "enclosure"), "href") : null,
        categories: ((e.category as Node[] | undefined) ?? []).map((c) => attr(c, "term") || text(c)).filter(Boolean).slice(0, 10),
      };
    });
    return {
      kind: "atom",
      title: stripTags(text(atom.title)),
      link: alt ? attr(alt, "href") || null : null,
      description: stripTags(text(atom.subtitle)).slice(0, 500) || null,
      imageUrl: text(atom.logo) || text(atom.icon) || null,
      author: stripTags(text((atom.author as Node | undefined)?.name)) || null,
      language: attr(atom, "xml:lang") || null,
      categories: [],
      newFeedUrl: null,
      items,
    };
  }
  return null;
}

/** Newest item date in a feed (watermark candidate). */
export function newestItemAt(items: FeedItem[]): Date | null {
  let best: Date | null = null;
  for (const it of items) if (it.publishedAt && (!best || it.publishedAt > best)) best = it.publishedAt;
  return best;
}
