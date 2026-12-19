/**
 * Text utilities for the detectors: a small HTML → blocks converter (no DOM library on the server), entity
 * decoding, bare-URL extraction, line normalisation for template detection, and ≤280-char evidence snippets.
 * Pure module.
 */
import { createHash } from "node:crypto";

export interface Link {
  url: string;
  /** Anchor text (may itself be a URL: Lex Fridman's feed shows the sponsor URL as text over a redirect href). */
  text: string;
  /** Destination host announced by the publisher (Cooperpress puts it in the anchor's title over a /link/ redirect). */
  hostHint?: string;
}

export interface Block {
  text: string;
  links: Link[];
  /** Came from h1–h6 (or a short all-bold paragraph). */
  heading: boolean;
  /** A horizontal rule / section break preceded this block. */
  breakBefore: boolean;
  /** Ids of the open container elements (div/section/aside/table/blockquote…) around this block, outermost first. */
  ctx?: number[];
}

const NAMED: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ensp: " ", emsp: " ", thinsp: " ", mdash: "—",
  ndash: "–", hellip: "…", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", sbquo: "‚", bdquo: "„", copy: "©",
  reg: "®", trade: "™", bull: "•", middot: "·", laquo: "«", raquo: "»", deg: "°", times: "×", euro: "€",
  pound: "£", yen: "¥", cent: "¢", sect: "§", para: "¶", dagger: "†", Dagger: "‡", prime: "′", Prime: "″",
  rarr: "→", larr: "←", uarr: "↑", darr: "↓", hearts: "♥", zwj: "", zwnj: "", shy: "", lrm: "", rlm: "",
  eacute: "é", egrave: "è", agrave: "à", aacute: "á", oacute: "ó", uacute: "ú", iacute: "í", ntilde: "ñ",
  uuml: "ü", ouml: "ö", auml: "ä", ccedil: "ç", szlig: "ß", frac12: "½", frac14: "¼", frac34: "¾", check: "✓",
};

export function decodeEntities(s: string): string {
  if (!s.includes("&")) return s;
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]{1,8});?/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      if (!Number.isFinite(n) || n <= 0 || n > 0x10ffff) return m;
      try {
        return String.fromCodePoint(n);
      } catch {
        return m;
      }
    }
    const v = NAMED[e] ?? NAMED[e.toLowerCase()];
    return v ?? m;
  });
}

const BLOCK_TAGS = new Set([
  "p", "div", "li", "ul", "ol", "h1", "h2", "h3", "h4", "h5", "h6", "br", "tr", "table", "tbody", "thead", "blockquote",
  "section", "article", "header", "footer", "aside", "main", "nav", "figure", "figcaption", "dd", "dt", "dl", "pre",
  "hr", "td", "th", "center", "form", "details", "summary",
]);
const SKIP_TAGS = new Set(["script", "style", "noscript", "svg", "head", "template", "iframe", "object", "video", "audio", "canvas", "select", "button"]);
const HEADING = /^h[1-6]$/;
const CONTAINERS = new Set(["div", "section", "aside", "article", "table", "blockquote", "figure", "header", "footer", "nav", "main", "details"]);
/** Raw-text elements: their content is never markup, the first closing tag ends them. */
const RAW_TEXT = new Set(["script", "style"]);
const TAG_NAME_CHAR = /[a-zA-Z0-9:-]/;
const LETTER = /[a-zA-Z]/;

function isWs(c: string): boolean {
  return c === " " || c === "\n" || c === "\t" || c === "\r" || c === "\f" || (c > "\x7f" && /\s/.test(c));
}

export type HtmlToken = { end: number } & (
  | { kind: "text"; text: string }
  | { kind: "comment" }
  | { kind: "cdata"; inner: string }
  | { kind: "tag"; name: string; closing: boolean; attrs: string; selfClosing: boolean }
);

/** Forward-only substring search with memo: positions only grow, so a result stays valid until it is passed. */
export class ForwardFinder {
  private memo = new Map<string, number>();
  constructor(private readonly s: string) {}
  find(needle: string, from: number): number {
    const prev = this.memo.get(needle);
    if (prev !== undefined && (prev === -1 || prev >= from)) return prev;
    const at = this.s.indexOf(needle, from);
    this.memo.set(needle, at);
    return at;
  }
}

/**
 * Linear HTML tokenizer (no backtracking regex over the document): the token starting at `i` — a text run, a
 * comment, CDATA or a tag. A tag ends at the first ">" outside a quoted attribute value; an unterminated quote is
 * read as an unquoted value; a tag that never closes turns the rest of the input into text. Searches only move
 * forward (ForwardFinder), so tokenizing a whole document costs O(length).
 */
export function nextHtmlToken(html: string, i: number, finder: ForwardFinder): HtmlToken {
  const n = html.length;
  if (html[i] !== "<") {
    const lt = html.indexOf("<", i);
    const end = lt < 0 ? n : lt;
    return { kind: "text", text: html.slice(i, end), end };
  }
  if (html.startsWith("<!--", i)) {
    const close = finder.find("-->", i + 4);
    if (close >= 0) return { kind: "comment", end: close + 3 };
  } else if (html.startsWith("<![CDATA[", i)) {
    const close = finder.find("]]>", i + 9);
    if (close >= 0) return { kind: "cdata", inner: html.slice(i + 9, close), end: close + 3 };
  } else {
    let p = i + 1;
    const closing = html[p] === "/";
    if (closing) p++;
    if (p < n && LETTER.test(html[p])) {
      const ns = p;
      while (p < n && TAG_NAME_CHAR.test(html[p])) p++;
      const name = html.slice(ns, p);
      const after = html[p];
      if (after === undefined || after === ">" || after === "/" || isWs(after)) {
        const attrsStart = p;
        let expectValue = false;
        while (p < n && html[p] !== ">") {
          const c = html[p];
          if (c === "=") {
            expectValue = true;
            p++;
          } else if (isWs(c)) {
            p++;
          } else if (expectValue) {
            expectValue = false;
            const close = c === '"' || c === "'" ? finder.find(c, p + 1) : -1;
            if (close >= 0) p = close + 1;
            else while (p < n && !isWs(html[p]) && html[p] !== ">") p++;
          } else {
            p++;
          }
        }
        // Never closed: the rest is text.
        if (p >= n) return { kind: "text", text: html.slice(i), end: n };
        const selfClosing = html[p - 1] === "/";
        return { kind: "tag", name, closing, attrs: html.slice(attrsStart, selfClosing ? p - 1 : p), selfClosing, end: p + 1 };
      }
    }
  }
  // A "<" that starts nothing: literal text up to the next "<".
  const next = html.indexOf("<", i + 1);
  const end = next < 0 ? n : next;
  return { kind: "text", text: html.slice(i, end), end };
}

/**
 * Where the element opened just before `from` ends (just after its closing tag), counting nesting of the same name
 * (raw-text elements end at the first closing tag); -1 when it never closes. One forward scan.
 */
function elementEnd(html: string, tag: string, from: number): number {
  const re = new RegExp(`<(/?)${tag}(?=[\\s/>])`, "gi");
  re.lastIndex = from;
  let depth = 1;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    if (m[1]) depth--;
    else if (!RAW_TEXT.has(tag)) depth++;
    if (depth === 0) {
      const gt = html.indexOf(">", m.index);
      return gt < 0 ? html.length : gt + 1;
    }
  }
  return -1;
}

/**
 * Remove comments and the given elements (with their content) in linear time — a replacement for
 * `/<(nav|…)\b[\s\S]*?<\/\1>/` style regexes, which rescan to the end of the input for every unclosed tag.
 * An element that never closes is left in place (only its opening tag is passed over), as the regex did.
 */
export function stripElements(html: string, tags: readonly string[]): string {
  const open = new RegExp(`<!--|<(${tags.join("|")})(?=[\\s/>])`, "gi");
  const finder = new ForwardFinder(html);
  const unclosed = new Set<string>();
  let out = "";
  let pos = 0;
  let m: RegExpExecArray | null;
  while ((m = open.exec(html))) {
    const at = m.index;
    let end = -1;
    if (m[0] === "<!--") {
      const c = finder.find("-->", at + 4);
      if (c >= 0) end = c + 3;
    } else {
      const tag = m[1].toLowerCase();
      if (!unclosed.has(tag)) {
        end = elementEnd(html, tag, at + m[0].length);
        if (end < 0) unclosed.add(tag);
      }
    }
    if (end < 0) continue;
    out += `${html.slice(pos, at)} `;
    pos = end;
    open.lastIndex = end;
  }
  return out + html.slice(pos);
}

/** Forward-only search for `</tag>` (any case, optional spaces): positions only grow, so one memo keeps it linear. */
function closingTagFinder(html: string, tag: string): (from: number) => [number, number] | null {
  const re = new RegExp(`</${tag}\\s*>`, "gi");
  let at = -2;
  let end = 0;
  return (from) => {
    if (at === -1) return null;
    if (at < from) {
      re.lastIndex = from;
      const m = re.exec(html);
      if (!m) {
        at = -1;
        return null;
      }
      at = m.index;
      end = at + m[0].length;
    }
    return [at, end];
  };
}

/** Attributes of every opening `<tag …>` in document order (one tokenizer walk: linear on any input). */
export function* openTags(html: string, tag: string): Generator<{ attrs: string; start: number; end: number }> {
  const finder = new ForwardFinder(html);
  let pos = 0;
  while (pos < html.length) {
    const lt = html.indexOf("<", pos);
    if (lt < 0) return;
    const tok = nextHtmlToken(html, lt, finder);
    pos = Math.max(tok.end, lt + 1);
    if (tok.kind === "tag" && !tok.closing && tok.name.toLowerCase() === tag) yield { attrs: tok.attrs, start: lt, end: pos };
  }
}

/**
 * Every `<tag …>…</tag>` whose content (up to the first closing tag) is at most `maxLen` characters, in document
 * order; scanning resumes after each element's closing tag. Linear: one tokenizer walk and one forward scan for
 * closing tags (replaces `/<tag[^>]*>([\s\S]*?)<\/tag>/` patterns, which rescan the input for every unclosed tag).
 */
export function* elements(html: string, tag: string, maxLen: number): Generator<{ attrs: string; inner: string; start: number; end: number }> {
  const nextClose = closingTagFinder(html, tag);
  const finder = new ForwardFinder(html);
  let pos = 0;
  while (pos < html.length) {
    const lt = html.indexOf("<", pos);
    if (lt < 0) return;
    const tok = nextHtmlToken(html, lt, finder);
    pos = Math.max(tok.end, lt + 1);
    if (tok.kind !== "tag" || tok.closing || tok.name.toLowerCase() !== tag || tok.selfClosing) continue;
    const c = nextClose(pos);
    if (!c) return; // no closing tag anywhere after this point
    if (c[0] - pos > maxLen) continue;
    yield { attrs: tok.attrs, inner: html.slice(pos, c[0]), start: lt, end: c[1] };
    pos = c[1];
  }
}

/** Content of the first `<tag>…</tag>` (≤ maxLen characters), or null. Linear. */
export function firstElementText(html: string, tag: string, maxLen = 2000): string | null {
  for (const e of elements(html, tag, maxLen)) return e.inner;
  return null;
}

/**
 * Remove each `<tag …>…</tag>` (up to its first closing tag, within `maxLen` characters) whose opening tag's
 * attributes pass `test`. Linear (see `elements`).
 */
export function stripElementsWhere(html: string, tag: string, test: (attrs: string) => boolean, maxLen = 20_000): string {
  const nextClose = closingTagFinder(html, tag);
  const finder = new ForwardFinder(html);
  let out = "";
  let kept = 0;
  let pos = 0;
  while (pos < html.length) {
    const lt = html.indexOf("<", pos);
    if (lt < 0) break;
    const tok = nextHtmlToken(html, lt, finder);
    pos = Math.max(tok.end, lt + 1);
    if (tok.kind !== "tag" || tok.closing || tok.name.toLowerCase() !== tag || !test(tok.attrs)) continue;
    const c = nextClose(pos);
    if (!c) break;
    if (c[0] - pos > maxLen) continue;
    out += `${html.slice(kept, lt)} `;
    pos = kept = c[1];
  }
  return out + html.slice(kept);
}

/**
 * Convert HTML to text blocks with their links. Each <br> ends a line (a block) too: podcast notes put one sponsor
 * per line inside a single <p>.
 */
export function htmlToBlocks(html: string): Block[] {
  const blocks: Block[] = [];
  let text = "";
  let links: Link[] = [];
  let heading = false;
  let boldDepth = 0;
  let boldChars = 0;
  let pendingBreak = false;
  const anchors: { href: string; start: number; hostHint?: string }[] = [];
  const stack: { id: number; tag: string }[] = [];
  let nextId = 1;

  const flush = (isBreak = false) => {
    // One pass over whitespace runs (a "\s*\n\s*" pattern backtracks quadratically on long runs).
    const t = text.replace(/[\s\u200b]+/g, " ").trim();
    if (t || links.length) {
      const allBold = boldChars > 0 && boldChars >= t.replace(/\s/g, "").length * 0.9 && t.length <= 90;
      blocks.push({ text: t, links, heading: heading || allBold, breakBefore: pendingBreak, ctx: stack.map((x) => x.id) });
      pendingBreak = false;
    }
    if (isBreak) pendingBreak = true;
    text = "";
    links = [];
    heading = false;
    boldChars = 0;
    anchors.length = 0;
  };

  const finder = new ForwardFinder(html);
  let pos = 0;
  while (pos < html.length) {
    const tok = nextHtmlToken(html, pos, finder);
    pos = Math.max(tok.end, pos + 1);
    if (tok.kind === "cdata") {
      // CDATA inside HTML: treat as markup again
      const inner = htmlToBlocks(tok.inner);
      for (const b of inner) blocks.push(b);
      continue;
    }
    if (tok.kind === "comment") continue;
    if (tok.kind === "tag") {
      const tagName = tok.name.toLowerCase();
      const closing = tok.closing;
      const attrs = tok.attrs;
      if (!closing && SKIP_TAGS.has(tagName) && !tok.selfClosing) {
        // Skipped elements (script, style, svg…) are jumped over in one forward search.
        const end = elementEnd(html, tagName, tok.end);
        pos = end < 0 ? html.length : end;
        continue;
      }
      if (tagName === "a") {
        if (!closing) {
          const href = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs);
          const h = href ? decodeEntities((href[1] ?? href[2] ?? href[3] ?? "").trim()) : "";
          const title = /\btitle\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
          const tv = title ? decodeEntities(title[1] ?? title[2] ?? "").trim().toLowerCase() : "";
          const hostHint = /^(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(tv) ? tv.replace(/^www\./, "") : undefined;
          anchors.push({ href: h, start: text.length, hostHint });
        } else {
          const a = anchors.pop();
          if (a && a.href && /^(?:https?:)?\/\//i.test(a.href)) {
            const link: Link = { url: a.href.startsWith("//") ? `https:${a.href}` : a.href, text: text.slice(a.start).replace(/\s+/g, " ").trim().slice(0, 300) };
            if (a.hostHint) link.hostHint = a.hostHint;
            links.push(link);
          }
        }
        continue;
      }
      if (tagName === "b" || tagName === "strong") {
        boldDepth += closing ? -1 : 1;
        if (boldDepth < 0) boldDepth = 0;
        continue;
      }
      if (tagName === "img" && !closing) {
        const alt = /\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
        // Image-only links (sponsor logos) keep their alt text as anchor text.
        if (alt && anchors.length) text += ` ${decodeEntities(alt[1] ?? alt[2] ?? "")} `;
        continue;
      }
      // Substack sponsor embeds keep their content in a data-attrs JSON blob, not in markup.
      if (!closing && /\bdata-attrs\s*=/.test(attrs) && /\bclass\s*=\s*["'][^"']{0,500}sponsor/i.test(attrs)) {
        const raw = /\bdata-attrs\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
        const json = decodeEntities(raw?.[1] ?? raw?.[2] ?? "");
        const hrefs = [...json.matchAll(/"(?:href|url)"\s*:\s*"(https?:\/\/[^"\\]+)"/g)].map((x) => x[1]);
        const texts = [...json.matchAll(/"text"\s*:\s*"([^"\\]{1,300})"/g)].map((x) => x[1]).join(" ").slice(0, 600);
        if (hrefs.length) {
          flush();
          blocks.push({ text: "Sponsor:", links: [], heading: true, breakBefore: true });
          blocks.push({ text: texts, links: [...new Set(hrefs)].map((u) => ({ url: u, text: "" })), heading: false, breakBefore: false });
          pendingBreak = true;
        }
      }
      if (BLOCK_TAGS.has(tagName)) {
        if (HEADING.test(tagName) && !closing) {
          flush();
          heading = true;
          continue;
        }
        flush(tagName === "hr");
        if (CONTAINERS.has(tagName) && !tok.selfClosing) {
          if (!closing) stack.push({ id: nextId++, tag: tagName });
          else {
            const at = stack.map((x) => x.tag).lastIndexOf(tagName);
            if (at >= 0) stack.length = at;
          }
        }
        continue;
      }
      continue;
    }
    if (tok.kind !== "text") continue;
    const chunk = decodeEntities(tok.text);
    if (boldDepth > 0) boldChars += chunk.replace(/\s/g, "").length;
    // In HTML, source newlines are whitespace; <br>/<p> end lines.
    text += chunk.replace(/\r?\n/g, " ");
  }
  flush();
  // Bare URLs in text that were not anchors (plain-text notes).
  for (const b of blocks) {
    const known = new Set(b.links.map((l) => l.url));
    for (const u of extractBareUrls(b.text)) if (!known.has(u)) b.links.push({ url: u, text: u });
  }
  return blocks;
}

/** Plain text → blocks (one per line; blank lines mark section breaks). */
export function textToBlocks(text: string): Block[] {
  const out: Block[] = [];
  let gap = false;
  for (const raw of text.split(/\r?\n/)) {
    const t = raw.replace(/\s+/g, " ").trim();
    if (!t) {
      gap = true;
      continue;
    }
    out.push({ text: t, links: extractBareUrls(t).map((u) => ({ url: u, text: u })), heading: false, breakBefore: gap });
    gap = false;
  }
  return out;
}

/** HTML or plain text → blocks. */
export function toBlocks(s: string): Block[] {
  return looksLikeHtml(s) ? htmlToBlocks(s) : textToBlocks(decodeEntities(s));
}

export function looksLikeHtml(s: string): boolean {
  return /<(?:p|br|a|div|li|ul|strong|b|em|h[1-6]|span|img)\b[^>]{0,2000}>/i.test(s);
}

const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>"'`]+|\b(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){1,8}(?:com|net|org|io|ai|co|app|dev|me|fm|tv|so|gg|xyz|us|uk|ca|de|fr|shop|store|health|link|to|ly|sh|tech|cloud|inc|club|life|today|news|blog|page|site|world|one|pro|info|biz|vc|gl|is|it|nl|eu|au|in|es|se|ch)(?:\/[^\s<>"'`]*)?/gi;

/** URLs in plain text, including scheme-less "brand.com/show" (common in podcast notes: "Go to drinkag1.com/lex"). */
export function extractBareUrls(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(URL_RE)) {
    let s = m[0].replace(/[)\].,;:!?'"’”»…]+$/u, "");
    const before = text.slice(Math.max(0, m.index - 1), m.index);
    if (before === "@") continue; // email address
    if (/^[^/]*@/.test(s)) continue;
    if (!/^(?:https?:\/\/|www\.)/i.test(s) && /^\d/.test(s)) continue;
    // version numbers / filenames like "node.js" never match the TLD list; "e.g." never reaches here.
    if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
    out.push(s);
  }
  return [...new Set(out)];
}

/** Normalised form of a line for template detection: lower-case, digits → #, URL queries dropped. */
export function normaliseLine(s: string): string {
  return s
    .toLowerCase()
    // Bounded URL run: an unbounded one backtracks quadratically on "http://http://…" without a "?" or "#".
    .replace(/(https?:\/\/[^\s?#]{1,2048})[?#][^\s]*/g, "$1")
    .replace(/\d+/g, "#")
    .replace(/[^\p{L}\p{N}#/.:\s-]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
}

/**
 * Lines (normalised) that occur in at least `minItems` distinct items: boilerplate a creator repeats in every
 * description (standing affiliate links, "music by…", social links). Computed per feed, in memory.
 */
export function templateLines(itemsLines: string[][], minItems = 5): Set<string> {
  const counts = new Map<string, number>();
  for (const lines of itemsLines) {
    const seen = new Set<string>();
    for (const l of lines) {
      const n = normaliseLine(l);
      if (n.length < 8 || seen.has(n)) continue;
      seen.add(n);
      counts.set(n, (counts.get(n) ?? 0) + 1);
    }
  }
  const out = new Set<string>();
  const threshold = Math.max(minItems, 2);
  for (const [k, v] of counts) if (v >= threshold) out.add(k);
  return out;
}

/** ≤ max chars around `focus` (or the start), on word boundaries, with ellipses. */
export function snippet(text: string, focus?: string | null, max = 280): string {
  const t = text.replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  let start = 0;
  if (focus) {
    const i = t.toLowerCase().indexOf(focus.toLowerCase());
    if (i > 0) start = Math.max(0, Math.min(i - Math.floor(max / 3), t.length - max));
  }
  let s = t.slice(start, start + max - 2);
  if (start > 0) s = `…${s.replace(/^\S*\s/, "")}`;
  if (start + max - 2 < t.length) s = `${s.replace(/\s\S*$/, "")}…`;
  return s.slice(0, max);
}

export function sha1(s: string): string {
  return createHash("sha1").update(s).digest("hex");
}

/**
 * Strip tags quickly (titles, short fields, page text). A tag is "<" up to the next ">" when that is within 2000
 * characters; otherwise the "<" is text. One forward scan with a memo of the next ">": linear on any input (the
 * regex form backtracks 2000 characters at every "<" of a run like "<<<<").
 */
export function stripTags(s: string): string {
  let out = "";
  let pos = 0;
  let gt = -2;
  for (let lt = s.indexOf("<"); lt >= 0; lt = s.indexOf("<", pos)) {
    if (gt !== -1 && gt <= lt) gt = s.indexOf(">", lt + 1);
    if (gt === -1) break; // no ">" after this point: the rest is text
    if (gt - lt - 1 > 2000) {
      out += s.slice(pos, lt + 1);
      pos = lt + 1;
      continue;
    }
    out += `${s.slice(pos, lt)} `;
    pos = gt + 1;
  }
  out += s.slice(pos);
  return decodeEntities(out).replace(/\s+/g, " ").trim();
}

/** URL-safe slug ("Lenny's Podcast" → "lennys-podcast"). */
export function slugify(s: string, max = 60): string {
  const out = s
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/['’`]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, max)
    .replace(/-+$/, "");
  return out || "x";
}
