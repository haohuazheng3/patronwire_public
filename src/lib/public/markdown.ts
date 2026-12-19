/**
 * A tiny, safe Markdown subset for blog posts (no dependencies, no HTML passthrough). Parsed into a small AST that
 * components/public/Markdown.tsx renders as React elements — never dangerouslySetInnerHTML, so a post can't inject
 * markup or scripts. Links are limited to http(s), mailto, site-relative paths and #anchors.
 *
 * Supported: frontmatter (`key: value` between --- lines), # / ## / ### / #### headings (with ids for a table of
 * contents), paragraphs, - / * / 1. lists, > quotes, ``` code fences, | tables |, --- rules, ![alt](src "caption")
 * images on their own line, and inline **bold**, *italic* / _italic_, `code`, [text](url).
 */

export type Inline =
  | { t: "text"; v: string }
  | { t: "strong"; c: Inline[] }
  | { t: "em"; c: Inline[] }
  | { t: "code"; v: string }
  | { t: "link"; href: string; c: Inline[] };

export type Block =
  | { t: "h"; level: 2 | 3 | 4; id: string; c: Inline[]; text: string }
  | { t: "p"; c: Inline[] }
  | { t: "ul"; items: Inline[][] }
  | { t: "ol"; items: Inline[][]; start: number }
  | { t: "quote"; c: Inline[] }
  | { t: "code"; lang: string; v: string }
  | { t: "table"; head: Inline[][]; rows: Inline[][][] }
  | { t: "hr" }
  | { t: "img"; src: string; alt: string; caption: string };

/* ------------------------------------------------------------------ frontmatter */

export function parseFrontmatter(src: string): { data: Record<string, string>; body: string } {
  const text = src.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const m = /^---\n([\s\S]*?)\n---\n?/.exec(text);
  if (!m) return { data: {}, body: text };
  const data: Record<string, string> = {};
  for (const line of m[1].split("\n")) {
    const kv = /^([A-Za-z][\w-]*)\s*:\s*(.*)$/.exec(line.trim());
    if (!kv) continue;
    let v = kv[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    data[kv[1]] = v;
  }
  return { data, body: text.slice(m[0].length) };
}

/* ------------------------------------------------------------------ links */

export function safeLink(href: string): string | null {
  const h = href.trim();
  if (/^https?:\/\//i.test(h)) {
    try {
      return new URL(h).toString();
    } catch {
      return null;
    }
  }
  if (/^mailto:[^\s]+@[^\s]+$/i.test(h)) return h;
  if (/^\/(?!\/)[^\s]*$/.test(h)) return h;
  if (/^#[\w-]+$/.test(h)) return h;
  return null;
}

function safeImage(src: string): string | null {
  const s = src.trim();
  if (/^https:\/\//i.test(s) || /^\/(?!\/)[^\s]*$/.test(s)) return s;
  return null;
}

export function slugify(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .replace(/[\s-]+/g, "-")
    .slice(0, 80);
}

/* ------------------------------------------------------------------ inline */

export function parseInline(src: string): Inline[] {
  const out: Inline[] = [];
  let buf = "";
  const flush = () => {
    if (buf) out.push({ t: "text", v: buf });
    buf = "";
  };
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "\\" && i + 1 < src.length && /[\\`*_[\]()#!|>-]/.test(src[i + 1])) {
      buf += src[i + 1];
      i += 2;
      continue;
    }
    if (ch === "`") {
      const end = src.indexOf("`", i + 1);
      if (end > i + 1) {
        flush();
        out.push({ t: "code", v: src.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }
    if (ch === "*" && src[i + 1] === "*") {
      const end = src.indexOf("**", i + 2);
      if (end > i + 2) {
        flush();
        out.push({ t: "strong", c: parseInline(src.slice(i + 2, end)) });
        i = end + 2;
        continue;
      }
    }
    if ((ch === "*" || ch === "_") && src[i + 1] !== ch && src[i + 1] !== " ") {
      // _ only at a word boundary (snake_case stays text)
      const boundaryOk = ch === "*" || i === 0 || /[\s(]/.test(src[i - 1]);
      const end = src.indexOf(ch, i + 1);
      if (boundaryOk && end > i + 1 && src[end - 1] !== " " && (ch === "*" || end + 1 >= src.length || /[\s.,;:!?)]/.test(src[end + 1]))) {
        flush();
        out.push({ t: "em", c: parseInline(src.slice(i + 1, end)) });
        i = end + 1;
        continue;
      }
    }
    if (ch === "[") {
      const close = findClosing(src, i, "[", "]");
      if (close > i && src[close + 1] === "(") {
        const pclose = findClosing(src, close + 1, "(", ")");
        if (pclose > close) {
          const label = src.slice(i + 1, close);
          const href = safeLink(src.slice(close + 2, pclose).split(/\s+/)[0] ?? "");
          flush();
          if (href) out.push({ t: "link", href, c: parseInline(label) });
          else out.push(...parseInline(label));
          i = pclose + 1;
          continue;
        }
      }
    }
    buf += ch;
    i++;
  }
  flush();
  return out;
}

function findClosing(s: string, open: number, a: string, b: string): number {
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    if (s[i] === "\\") {
      i++;
      continue;
    }
    if (s[i] === a) depth++;
    else if (s[i] === b) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

export function inlineText(c: Inline[]): string {
  return c.map((x) => (x.t === "text" || x.t === "code" ? x.v : inlineText(x.c))).join("");
}

/* ------------------------------------------------------------------ blocks */

function splitRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|")) s = s.slice(0, -1);
  return s.split(/(?<!\\)\|/).map((c) => c.trim());
}

export function parseMarkdown(src: string): Block[] {
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  const out: Block[] = [];
  const usedIds = new Map<string, number>();
  const uniqueId = (text: string) => {
    const base = slugify(text) || "section";
    const n = usedIds.get(base) ?? 0;
    usedIds.set(base, n + 1);
    return n === 0 ? base : `${base}-${n + 1}`;
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) {
      i++;
      continue;
    }
    // code fence
    const fence = /^```\s*([\w-]*)\s*$/.exec(trimmed);
    if (fence) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i].trim())) body.push(lines[i++]);
      i++; // closing fence
      out.push({ t: "code", lang: fence[1] ?? "", v: body.join("\n") });
      continue;
    }
    // heading
    const h = /^(#{1,4})\s+(.+?)\s*#*$/.exec(trimmed);
    if (h) {
      const level = Math.max(2, h[1].length) as 2 | 3 | 4;
      const c = parseInline(h[2]);
      const text = inlineText(c);
      out.push({ t: "h", level, id: uniqueId(text), c, text });
      i++;
      continue;
    }
    // rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      out.push({ t: "hr" });
      i++;
      continue;
    }
    // image on its own line
    const img = /^!\[([^\]]*)\]\((\S+?)(?:\s+"([^"]*)")?\)$/.exec(trimmed);
    if (img) {
      const s = safeImage(img[2]);
      if (s) out.push({ t: "img", src: s, alt: img[1], caption: img[3] ?? "" });
      i++;
      continue;
    }
    // table: header row + separator row
    if (trimmed.startsWith("|") && i + 1 < lines.length && /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?$/.test(lines[i + 1].trim())) {
      const head = splitRow(trimmed).map(parseInline);
      i += 2;
      const rows: Inline[][][] = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) rows.push(splitRow(lines[i++]).map(parseInline));
      out.push({ t: "table", head, rows });
      continue;
    }
    // quote
    if (trimmed.startsWith(">")) {
      const body: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) body.push(lines[i++].trim().replace(/^>\s?/, ""));
      out.push({ t: "quote", c: parseInline(body.join(" ")) });
      continue;
    }
    // lists
    const ul = /^[-*+]\s+/.test(trimmed);
    const olm = /^(\d{1,4})[.)]\s+/.exec(trimmed);
    if (ul || olm) {
      const items: Inline[][] = [];
      const re = ul ? /^[-*+]\s+/ : /^\d{1,4}[.)]\s+/;
      let cur: string | null = null;
      while (i < lines.length) {
        const l = lines[i];
        const t = l.trim();
        if (!t) break;
        if (re.test(t)) {
          if (cur !== null) items.push(parseInline(cur));
          cur = t.replace(re, "");
        } else if (/^\s{2,}/.test(l) && cur !== null) {
          cur += ` ${t}`;
        } else break;
        i++;
      }
      if (cur !== null) items.push(parseInline(cur));
      out.push(ul ? { t: "ul", items } : { t: "ol", items, start: Number(olm![1]) });
      continue;
    }
    // paragraph: until a blank line or another block start
    const para: string[] = [trimmed];
    i++;
    while (i < lines.length) {
      const t = lines[i].trim();
      if (!t || /^(#{1,4}\s|```|>|[-*+]\s|\d{1,4}[.)]\s|\||!\[)/.test(t) || /^(-{3,}|\*{3,}|_{3,})$/.test(t)) break;
      para.push(t);
      i++;
    }
    out.push({ t: "p", c: parseInline(para.join(" ")) });
  }
  return out;
}

/** Headings for a table of contents (h2 and h3). */
export function toc(blocks: Block[]): { id: string; text: string; level: 2 | 3 }[] {
  return blocks.flatMap((b) => (b.t === "h" && b.level <= 3 ? [{ id: b.id, text: b.text, level: b.level as 2 | 3 }] : []));
}

/** Plain-text word count (reading time, RSS descriptions). */
export function wordCount(blocks: Block[]): number {
  let n = 0;
  const count = (s: string) => {
    n += s.split(/\s+/).filter(Boolean).length;
  };
  for (const b of blocks) {
    if (b.t === "h") count(b.text);
    else if (b.t === "p" || b.t === "quote") count(inlineText(b.c));
    else if (b.t === "ul" || b.t === "ol") b.items.forEach((it) => count(inlineText(it)));
    else if (b.t === "table") b.rows.forEach((r) => r.forEach((c) => count(inlineText(c))));
  }
  return n;
}
