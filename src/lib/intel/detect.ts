/**
 * Sponsor detection — pure, deterministic, no I/O. Input: one content item (episode notes, newsletter issue, video
 * description) plus what we know about its creator. Output: sponsor candidates with signals, a 0–100 confidence,
 * a ≤280-char evidence snippet and the sponsor link as published.
 *
 * How a candidate is found (precision first — a wrong "X sponsored Y" costs more than a missed one):
 *  1. Sponsor sections: a header ("Sponsors:", "Thank you to our sponsors", "PRESENTED BY EXA", "Today's partner",
 *     "A message from our sponsor, incident.io:") opens a section that runs to the next label / heading / rule;
 *     trailing labels ("Meticulous SPONSOR", Cooperpress) and "(Sponsor)" tags mark the lines before them; an item
 *     whose title says "[Sponsor]" is one section.
 *  2. Disclosure phrases in the same line or paragraph ("This episode is brought to you by…", "sponsored by",
 *     "#ad", "thanks to X for sponsoring", "Support for this podcast comes from…").
 *  3. Link evidence: the registrable domain of each outbound link (shorteners flagged for one resolution, affiliate
 *     networks mapped without a request, creator infrastructure dropped), paid UTMs (utm_medium=paid-email,
 *     sponsorship, influencer…), vanity paths (brand.com/<show>), promo codes ("use code LEX"), chapter markers
 *     ("(00:04:47) Sponsor: ROKA").
 *  4. Names written next to the evidence ("Crosby:", "brought to you by Notion and Shopify") must agree with the link
 *     domain to earn the name-match bonus; ambiguous names never stand alone (they only appear inside a disclosure).
 *  5. Penalties: a line the creator repeats in ≥5 recent items (standing affiliate links), name-only mentions.
 * Kinds: affiliate (network fingerprint / affiliate disclosure without a paid disclosure), gifted ("sent to me by"),
 * program ("I'm a <Brand> ambassador"), otherwise paid.
 */
import type { Platform } from "./taxonomy";
import { classifyUrl, cleanUrl, linkSignals, nameFromDomain, registrableDomain, staticBrandDomain, type Network } from "./domains";
import { extractBareUrls, normaliseLine, snippet, toBlocks, type Block, type Link } from "./text";

export type CandidateKind = "paid" | "affiliate" | "gifted" | "program";

export interface CreatorContext {
  /** The creator's own registrable domains (site, feed host if self-hosted, own shortener). */
  ownDomains: string[];
  /** Lower-case tokens a vanity path would use: show slug parts, site label, host first names. */
  slugHints: string[];
  /** Normalised lines repeated in ≥5 of the creator's recent items (lib/intel/text.ts templateLines). */
  templateLines?: Set<string>;
}

export interface DetectInput {
  platform: Platform;
  title?: string | null;
  /** HTML or plain text of the description / body. */
  body?: string | null;
  /** Extra links that belong to the item but not to the body (e.g. Substack sponsor embeds). */
  extraLinks?: Link[];
  /** The item's own link; for items titled "[Sponsor] X" it is the sponsor's URL (Daring Fireball). */
  itemLink?: string | null;
  creator: CreatorContext;
  /** Final URLs for links that needed one resolution (raw URL → final URL), from lib/intel/resolve.ts. */
  resolved?: ReadonlyMap<string, string>;
}

export interface SponsorCandidate {
  /** Merge key: registrable domain, "url:<raw>" (needs resolution) or "name:<norm>". */
  key: string;
  domain: string | null;
  brandName: string | null;
  kind: CandidateKind;
  signals: string[];
  confidence: number;
  evidence: string;
  /** Sponsor link as published, reader ids stripped. */
  linkUrl: string | null;
  /** The raw link (what lib/intel/resolve.ts resolves). */
  rawUrl: string | null;
  promoCode: string | null;
  needsResolve: boolean;
  network: Network | null;
  merchantKey: string | null;
  nameHint: string | null;
  /** Section or disclosure context (what makes a domain candidate "disclosure-backed"). */
  disclosed: boolean;
}

export interface DetectResult {
  candidates: SponsorCandidate[];
  /** Dynamic ad insertion markers (megaphone adchoices, podtrac…): notes miss some sponsors. */
  dai: boolean;
  /** The item has at least one sponsor section / disclosure. */
  hasSponsorContext: boolean;
  /** Text lines (for template detection across items). */
  lines: string[];
}

/* ------------------------------------------------------------------ vocabulary */

const HEADER_START =
  /^[^\p{L}\p{N}]*(?:(?:a\s+)?(?:big\s+|huge\s+|special\s+)?thanks?\s+(?:you\s+)?to\s+(?:our|today'?s|this\s+\w+'?s)\s+(?:sponsors?|partners?)|(?:our|today[’']?s|this\s+(?:week|episode|issue|edition|month)[’']?s?)\s+(?:sponsors?|partners?)|sponsors?\b|sponsored\s+(?:by|links?)|presented\s+by|brought\s+to\s+you\s+by|together\s+with|in\s+partnership\s+with|(?:a\s+)?(?:word|message|note)s?\s+from\s+(?:our\s+|the\s+|today[’']?s\s+)?(?:sponsors?|partners?)|from\s+our\s+(?:sponsors?|partners?)|support\s+for\s+.{0,40}?\s+comes\s+from|(?:featured|episode|show|issue)\s+sponsors?|sponsor(?:ship)?\s+(?:message|spotlight|segment|links?|section)|partner(?:ed)?\s+(?:content|post|message|spotlight))/iu;

const DISCLOSURE: RegExp[] = [
  /\b(?:this|today[’']?s)\s+(?:video|episode|show|podcast|issue|newsletter|edition|post|email|article|piece|segment|conversation|interview|story|read|guide|week[’']?s\s+issue)\s+(?:is|was)\s+(?:a\s+|in\s+part\s+)?(?:sponsored|brought\s+to\s+you|presented|supported|made\s+possible|underwritten)\b/i,
  /\bbrought\s+to\s+you(?:\s+in\s+part)?\s+by\b/i,
  /\bthanks?\s+(?:you\s+)?to\s+(?:our\s+(?:sponsors?|partners?)\b|[^.!?\n]{2,40}?\s+for\s+(?:sponsoring|supporting\s+(?:the|this|today)|partnering|making\s+this))/i,
  /(?:^|\s)#(?:ad|sponsored|paidpartnership|spon|sponsor)\b/i,
  /\bpaid\s+(?:promotion|partnership|sponsorship|placement)\b/i,
  /\b(?:today[’']?s|this\s+(?:week|episode|issue|edition)[’']?s?)\s+(?:sponsors?|partners?)\b/i,
  /\bour\s+sponsors?\b/i,
  /\b(?:sponsor(?:ed)?\s+(?:message|segment|content|post|section|spotlight|link)|(?:message|word)\s+from\s+(?:our\s+)?(?:sponsors?|partners?))\b/i,
  /\(\s*sponsor(?:ed)?\s*\)|\[\s*sponsor(?:ed)?\s*\]/i,
  /\bsupport\s+for\s+(?:this|the|today[’']?s)\s+(?:show|podcast|episode|program|newsletter)\s+comes\s+from\b/i,
  /\bsponsors?\s*:/i,
];

/**
 * Weaker phrases count only at the start of a line or in a short line: "In partnership with Notion" is a disclosure,
 * "Machine Gods launched in partnership with NPR" or "a study sponsored by the NIH" in an article is not.
 */
const POSITIONAL_DISCLOSURE = /^[^\p{L}]*(?:(?:this\s+\w+\s+(?:is|was)\s+)?(?:sponsored|presented|underwritten|made\s+possible|supported)(?:\s+in\s+part)?\s+by|in\s+(?:paid\s+)?partnership\s+with|together\s+with|(?:today[’']?s\s+)?\w+\s+(?:is\s+)?(?:sponsored|presented)\s+by)\b/iu;
const SHORT_DISCLOSURE = /\b(?:sponsored|presented|underwritten)(?:\s+in\s+part)?\s+by\b|\bin\s+(?:paid\s+)?partnership\s+with\b/i;

function isDisclosure(text: string): boolean {
  if (SOLICIT.test(text)) return false;
  if (DISCLOSURE.some((re) => re.test(text))) return true;
  if (POSITIONAL_DISCLOSURE.test(text)) return true;
  return text.length <= 140 && SHORT_DISCLOSURE.test(text);
}

const AFFILIATE_DISCLOSURE =
  /\baffiliate\s+links?\b|\b(?:i|we)\s+(?:may\s+)?(?:earn|receive|get|make)\s+(?:a\s+)?(?:small\s+)?(?:commission|kickback)\b|\bamazon\s+associate\b|\bas\s+an\s+affiliate\b|\baffiliate\s+(?:disclosure|partner)\b|\b(?:commission|affiliate\s+fee)\s+(?:if|when)\s+you\s+(?:buy|purchase|sign)\b/i;
const GIFTED = /\b(?:sent|provided|gifted|loaned|given)\s+(?:to\s+(?:me|us)\s+)?(?:by|for\s+(?:free|review)|free\s+of\s+charge)\b|\b(?:product|unit|sample|review\s+unit)s?\s+(?:was|were)\s+(?:provided|sent|gifted|loaned)\b|\bpr\s+(?:package|sample)\b/i;
const PROGRAM = /\b(?:i[’']?m|i\s+am|we[’']?re|we\s+are)\s+(?:a|an|now\s+a|proud(?:ly)?\s+(?:a|an))\s+([A-Z][\w&.'’ -]{1,30}?)\s+(?:ambassador|creator\s+partner|partner\s+creator)\b/;

const PROMO: RegExp[] = [
  /\b(?:use|enter|apply|with)\s+(?:my\s+|the\s+|our\s+)?(?:promo\s*|discount\s*|coupon\s*|offer\s*)?code\s*[:\-]?\s*["'“‘]?([A-Z0-9][A-Za-z0-9_-]{1,24})\b/i,
  /\b(?:promo|discount|coupon|offer)\s+code\s*[:\-]?\s*["'“‘]?([A-Z0-9][A-Za-z0-9_-]{1,24})\b/i,
  /\bcode\s+["'“‘]?([A-Z][A-Z0-9_-]{1,24})["'”’]?\s+(?:at\s+checkout|for\s+\d|to\s+(?:get|save|claim))/,
];
const PROMO_STOP = new Set(["at", "for", "to", "and", "the", "when", "below", "here", "checkout", "above", "on", "in", "from", "is", "of", "you", "your", "it", "this", "that", "my", "our", "a", "an", "or"]);

const CHAPTER = /^\s*[([]?(?:\d{1,2}:)?\d{1,2}:\d{2}[)\]]?\s*[-–—:|.]?\s*(?:ad\s+break|ad|sponsor(?:ed)?(?:\s+(?:break|segment|message|read|spot))?|thanks?\s+to)\b(?:\s*[:\-–—]\s*(.{2,60}))?/i;

/** Calls for sponsors ("Sponsor a newsletter", "Interested in sponsoring?") are not sponsors. */
const SOLICIT = /\b(?:become|be|want\s+to\s+be)\s+an?\s+(?:sponsor|partner)\b|\bsponsor\s+(?:a|this|the|our|us|an?\s+(?:episode|issue))\b(?!\s+(?:is|was|are))|\binterested\s+in\s+(?:sponsoring|advertising|partnering)\b|\bsponsorship\s+(?:opportunit|inquir|enquir|info|kit|deck|rates|packages?)|\badvertis(?:e|ing)\s+(?:with|in|on)\s+(?:us|the|this|our)\b|\b(?:to|can|want\s+to)\s+sponsor\s+(?:the|this|our|an?)\b|\bsponsor\s+us\b|\bsponsorships?\s*@|\bpartnerships?\s*@/i;

/** "the companies who sponsor this show", "proud to sponsor the…": thanks and disclosures, not calls for sponsors. */
const BENIGN_SPONSOR = /\b(?:who|that|which)\s+(?:help\s+)?sponsors?\s+(?:this|the|our|us)\b|\bproud(?:ly)?\s+to\s+sponsor\b/gi;

/** Where a call for sponsors starts in the text (-1 = none); thanks such as "who sponsor this show" do not count. */
function solicitAt(text: string): number {
  const m = SOLICIT.exec(text.replace(BENIGN_SPONSOR, (x) => " ".repeat(x.length)));
  return m ? m.index : -1;
}

/** A call for sponsors ("Want to sponsor this newsletter?", "Advertise with us"): ends a sponsor section, never a sponsor. */
export function isSolicitation(text: string): boolean {
  return solicitAt(text) >= 0;
}

/**
 * Links of a block that sit wholly before `at` in its text: the sponsor copy ahead of a call for sponsors in the same
 * paragraph ("Sponsored by Acme: acme.com/show. Want to sponsor an episode? …"). Links whose anchor text cannot be
 * placed (image-only) are dropped.
 */
function linksBefore(b: Block, at: number): Link[] {
  return b.links.filter((l) => {
    if (!l.text) return false;
    const i = b.text.indexOf(l.text);
    return i >= 0 && i + l.text.length <= at;
  });
}

/**
 * Editorial prose inside what looked like a sponsor section: a long paragraph that is neither a disclosure nor a
 * "Name: …" list line. After the sponsor copy, such a paragraph is the newsletter's own content (a lead story),
 * so it ends the section.
 */
const PROSE_MIN = 140;
/** A first body block longer than this that is not a "Name: …" line is ad copy (one sponsor's paragraph). */
const AD_COPY_MIN = 80;
function isProse(b: Block): boolean {
  return !b.heading && b.text.length > PROSE_MIN && !isDisclosure(b.text) && listName(b.text) === null;
}

const SECTION_LABEL = /^[A-Z][A-Z0-9 &'’/\-]{2,40}:?$/;
const SHORT_LABEL = /^[\p{L}][\p{L}\p{N} &'’/\-]{1,30}:$/u;
const DAI = /megaphone\.fm\/adchoices|podcastchoices\.com\/adchoices|art19\.com\/privacy|omnystudio\.com\/listener|acast\.com\/privacy|learn more about your ad choices|podtrac\.com|chtbl\.com|chrt\.fm|pdst\.fm|claritaspod\.com|pscrb\.fm|arttrk\.com|mgln\.ai/i;
const TITLE_SPONSORED = /^\s*[[(]?\s*sponsor(?:ed)?\s*(?:post)?\s*[\])]?\s*[:\-–—|]\s*|^\s*[[(]\s*sponsor(?:ed)?\s*[\])]\s*|\s[[(]\s*sponsor(?:ed)?\s*[\])]\s*$|^\s*sponsored\s+by\s+/i;

const GENERIC_NAMES = new Set([
  "our", "the", "my", "you", "these", "those", "following", "listeners", "people", "everyone", "sponsors", "sponsor", "partners",
  "partner", "today", "this", "viewers", "readers", "supporters", "members", "patrons", "check", "below", "us", "them", "links",
  "discounts", "go", "go to", "visit", "note", "learn more", "transcript", "outline", "timestamps", "chapters", "episode",
  "show notes", "website", "twitter", "instagram", "youtube", "spotify", "apple podcasts", "subscribe", "support", "listen",
  "watch", "read more", "click here", "here", "sign up", "join", "free", "get", "featuring", "guest", "host", "hosts",
  "producer", "music", "credits", "contact", "feedback", "ama", "hiring", "other", "links mentioned", "resources", "sources",
  "related", "more", "and", "all", "you all", "listeners like you", "our listeners", "a listener", "patreon", "the show",
  "the podcast", "advertising", "ads", "ad choices", "privacy", "disclaimer", "disclosures", "email", "newsletter", "today's",
]);

/* ------------------------------------------------------------------ helpers */

export function normName(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function cleanName(raw: string): string | null {
  const s = raw
    .replace(/https?:\/\/\S+/g, "")
    .replace(/\s*[:(—–|].*$/, "")
    .replace(/\s+-\s.*$/, "")
    .replace(/^[\s"'“‘*•·\-–—]+|[\s"'”’*•·.,!?\-–—→»›]+$/g, "")
    .replace(/^(?:our\s+(?:friends|pals)\s+at|the\s+(?:folks|team)\s+at|our\s+partners?\s+at|our\s+sponsors?\s+at)\s+/i, "")
    .trim();
  if (s.length < 2 || s.length > 40) return null;
  const words = s.split(/\s+/);
  if (words.length > 5) return null;
  if (!/^[A-Z0-9]/.test(s) && !/^[a-z0-9][\w-]*\.[a-z]{2,}$/.test(s)) return null;
  if (GENERIC_NAMES.has(s.toLowerCase())) return null;
  if (/^\d+$/.test(s)) return null;
  // "Go to x", "Visit x": instructions, not names.
  if (/^(?:go|visit|head|check|use|get|try|sign|click|download|learn|see|find|text|call|start|register|claim|grab|order|buy|apply|read|watch|listen|subscribe|explore|discover|request|schedule|reserve|tap|follow|view)\b/i.test(s)) return null;
  return s;
}

/** Brand names in a captured phrase: "Notion, Shopify and LMNT" → ["Notion", "Shopify", "LMNT"]. */
export function splitNames(captured: string): string[] {
  const out: string[] = [];
  for (const piece of captured.split(/\s*(?:,|;|\s&\s|\band\b|\s\+\s|\s\/\s)\s*/i)) {
    const n = cleanName(piece);
    if (n) out.push(n);
  }
  return out.slice(0, 8);
}

const CAPTURES: RegExp[] = [
  /(?:presented|sponsored|brought\s+to\s+you|supported|underwritten|made\s+possible)(?:\s+in\s+part)?\s+by\s*:?\s*(.{2,160}?)(?=[.!?;:](?:\s|$)|\n|\s[-–—]\s|$)/i,
  /(?:together\s+with|in\s+(?:paid\s+)?partnership\s+with)\s*:?\s*(.{2,80}?)(?=[.!?;:](?:\s|$)|\n|\s[-–—]\s|$)/i,
  /thanks?\s+(?:you\s+)?to\s+(?!our\s)(.{2,60}?)\s+for\s+(?:sponsoring|supporting\s+(?:the|this|today)|partnering|making\s+this)/i,
  /(?:message|word|note)\s+from\s+(?:our\s+|today[’']?s\s+)?(?:sponsors?|partners?)\s*[,:]?\s*(.{2,60}?)(?=[.!?;:](?:\s|$)|\n|\s[-–—]\s|$)/i,
  /(?:today[’']?s|this\s+(?:week|episode|issue|edition)[’']?s?|our)\s+(?:sponsors?|partners?)\s*(?:is|are|:|[-–—])\s*(.{2,120}?)(?=[.!?;:](?:\s|$)|\n|\s[-–—]\s|$)/i,
  /support\s+for\s+.{0,40}?\s+comes\s+from\s+(.{2,80}?)(?=[.!?;:](?:\s|$)|\n|,\s|$)/i,
  /^[^\p{L}]*sponsors?\s*:\s*(.{2,160}?)(?=[.!?](?:\s|$)|\n|\s[-–—]\s|$)/iu,
];

function capturedNames(text: string): string[] {
  const names: string[] = [];
  for (const re of CAPTURES) {
    const m = re.exec(text);
    if (m?.[1]) names.push(...splitNames(m[1]));
  }
  return [...new Set(names)];
}

/** "Crosby: AI law firm…", "Coder.com – Secure environments…", "AG1: https://…" → the leading name. */
function listName(text: string): string | null {
  const m = /^[-–•*·\s]*([A-Z0-9][\w&.'’+! ]{0,38}?[\w.!+])\s*(?::|\s[–—|-]\s|\s?[–—])\s*\S/.exec(text);
  if (!m) return null;
  return cleanName(m[1]);
}

function isLabel(b: Block): boolean {
  const t = b.text;
  if (!t) return false;
  if (HEADER_START.test(t)) return false;
  return SECTION_LABEL.test(t) || (SHORT_LABEL.test(t) && t.split(/\s+/).length <= 4);
}

const STANDALONE_LABEL = /^[^\p{L}]*(?:sponsored|sponsors?|partner(?:ed)?|advertisement|promoted|paid\s+(?:post|content|partnership))[^\p{L}]*$/iu;

function isHeader(b: Block): boolean {
  const t = b.text;
  if (!t || t.length > 160) return false;
  if (SOLICIT.test(t)) return false;
  if (STANDALONE_LABEL.test(t)) return true;
  if (!HEADER_START.test(t)) return false;
  // "Sponsors" as a word inside a sentence ("sponsors of the event") is not a header: require a short block or a
  // header-shaped start.
  return t.length <= 90 || /^[^\p{L}]*(?:sponsors?\s*:|presented\s+by|brought\s+to\s+you\s+by|together\s+with|in\s+partnership\s+with|thanks?\s+(?:you\s+)?to\s+our\s+sponsors?|(?:a\s+)?(?:word|message)\s+from)/iu.test(t);
}

/** "Meticulous SPONSOR" (Cooperpress): a name followed by a sponsor tag marks the lines above it. */
function trailingLabelName(text: string): string | null | undefined {
  const m = /^(.{2,60}?)\s+(?:sponsor(?:ed)?|partner)$/i.exec(text);
  if (m) return cleanName(m[1]);
  return undefined;
}

function domainLabels(domain: string): string[] {
  const base = domain.split(".")[0] ?? domain;
  const stripped = normName(nameFromDomain(domain));
  return [...new Set([base.replace(/[^a-z0-9]/g, ""), stripped].filter((x) => x.length >= 2))];
}

/** Does a written name refer to this domain? ("Our Place" ↔ fromourplace.com, "AG1" ↔ drinkag1.com). */
const NAME_PREFIXES = ["get", "try", "use", "join", "go", "hey", "hello", "with", "drink", "my", "the", "meet", "ask", "on", "shop", "buy", "eat", "wear", "be", "we", "i"];
const NAME_SUFFIXES = ["app", "hq", "ai", "io", "labs", "lab", "inc", "co", "official", "hub", "usa", "us", "now", "online", "health", "money", "pay", "shop", "store", "meals", "home", "sleep", "the", "group"];

export function nameMatchesDomain(name: string, domain: string): boolean {
  const n = normName(name);
  if (n.length < 2) return false;
  for (const l of domainLabels(domain)) {
    if (l === n) return true;
    if (n.length >= 4 && (l.startsWith(n) || n.startsWith(l) || l.includes(n))) return true;
    if (n.length === 3 && l.length <= 9 && l.endsWith(n)) return true;
    // Short names on prefixed/suffixed domains: DX ↔ getdx.com, Lingo ↔ hellolingo.com, Coda ↔ codahq.com.
    for (const p of NAME_PREFIXES) if (l === p + n) return true;
    for (const x of NAME_SUFFIXES) if (l === n + x) return true;
  }
  return false;
}

function vanityPath(url: string, hints: string[]): boolean {
  if (!hints.length) return false;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  const segs = u.pathname.split("/").filter(Boolean).map((s) => s.toLowerCase().replace(/[^a-z0-9]/g, ""));
  // Path segments and referral params only. Never utm_*: beehiiv appends utm_source=<publication> to every link,
  // and Ghost appends ?ref=<site domain> (a value with a dot) to every outbound link.
  const params = ["ref", "via", "promo", "code", "coupon", "discount", "aff", "fpr"]
    .map((k) => u.searchParams.get(k) ?? "")
    .filter((v) => v && !v.includes("."));
  const vals = [...segs.slice(0, 2), ...params.map((v) => v.toLowerCase().replace(/[^a-z0-9]/g, ""))];
  for (const v of vals) {
    if (!v) continue;
    for (const h of hints) {
      if (h.length < 3) continue;
      if (v === h || (h.length >= 4 && v.startsWith(h) && v.length <= h.length + 6)) return true;
    }
  }
  return false;
}

function promoCodes(text: string, hints: string[]): string[] {
  const out: string[] = [];
  for (const re of PROMO) {
    const m = re.exec(text);
    if (!m) continue;
    const c = m[1];
    if (PROMO_STOP.has(c.toLowerCase())) continue;
    const isCaps = /^[A-Z0-9_-]+$/.test(c) && /[A-Z]/.test(c);
    const hinted = hints.some((h) => h.length >= 3 && c.toLowerCase().replace(/[^a-z0-9]/g, "").startsWith(h));
    if (isCaps || /\d/.test(c) || hinted) out.push(c.toUpperCase());
  }
  return [...new Set(out)];
}

/* ------------------------------------------------------------------ detection */

interface Section {
  start: number;
  end: number; // inclusive
  names: string[];
  header: string;
  /** The item's title marks the whole item as sponsored ("[Sponsor] Copilot Money"). */
  fromTitle?: boolean;
}

interface Occurrence {
  key: string;
  domain: string | null;
  rawUrl: string | null;
  needsResolve: boolean;
  network: Network | null;
  merchantKey: string | null;
  nameHint: string | null;
  names: Set<string>;
  signals: Set<string>;
  kinds: Set<CandidateKind>;
  promo: string | null;
  evidence: string;
  focus: string | null;
  inSection: boolean;
  disclosed: boolean;
  template: boolean;
  nameOnly: boolean;
  blockIdx: number;
}

/** Effective sponsor URL of a link: the anchor text wins when it shows a URL on another domain than the href. */
function effectiveUrl(link: Link, own: string[]): string {
  const textUrl = extractBareUrls(link.text)[0];
  if (!textUrl) return link.url;
  const hrefDom = registrableDomain(hostSafe(link.url) ?? "") ?? "";
  const textDom = registrableDomain(hostSafe(textUrl) ?? "") ?? "";
  if (!textDom || textDom === hrefDom) return link.url;
  const hc = classifyUrl(link.url, own);
  if (hc.type === "own" || hc.type === "shortener" || hc.type === "infra") return textUrl;
  return link.url;
}

/** Creator-owned click-tracking paths (javascriptweekly.com/link/194285/rss, lexfridman.com/s/crosby-ep506-sc). */
const OWN_REDIRECT = /^\/(?:link|links|l|go|r|out|redirect|click|s|visit)\/[\w.-]+/i;

function pathOf(u: string): string {
  try {
    return new URL(u).pathname;
  } catch {
    return "";
  }
}

function mergeSignals(a: ReturnType<typeof linkSignals>, b: ReturnType<typeof linkSignals> | null): ReturnType<typeof linkSignals> {
  if (!b) return a;
  return {
    ...a,
    paidUtm: a.paidUtm || b.paidUtm,
    sponsorUtm: a.sponsorUtm || b.sponsorUtm,
    affiliateUtm: a.affiliateUtm || b.affiliateUtm,
    promoCode: a.promoCode ?? b.promoCode,
    refValue: a.refValue ?? b.refValue,
  };
}

/** The brand's name as the text writes it ("…WorkOS gives you all three…" for workos.com). */
export function nameInText(text: string, domain: string): string | null {
  const labels = domainLabels(domain).filter((l) => l.length >= 3);
  if (!labels.length) return null;
  const words = text.match(/[\p{L}\p{N}][\p{L}\p{N}.&'’+-]*/gu) ?? [];
  for (let i = 0; i < words.length; i++) {
    for (const span of [1, 2, 3]) {
      if (i + span > words.length) continue;
      const phrase = words.slice(i, i + span).join(" ").replace(/[.'’]+$/, "");
      const n = normName(phrase);
      if (labels.includes(n) && /^[\p{Lu}\p{N}]/u.test(phrase)) return phrase;
    }
  }
  return null;
}

function hostSafe(u: string): string | null {
  try {
    return new URL(u).hostname;
  } catch {
    return null;
  }
}

export function detect(input: DetectInput): DetectResult {
  const { creator } = input;
  const own = creator.ownDomains.map((d) => d.toLowerCase());
  const hints = [...new Set(creator.slugHints.map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, "")).filter((h) => h.length >= 3))];
  const body = input.body ?? "";
  const blocks = toBlocks(body);
  if (input.extraLinks?.length) blocks.push({ text: "Sponsor:", links: [], heading: true, breakBefore: true }, { text: input.extraLinks.map((l) => l.text).join(" ").slice(0, 400), links: input.extraLinks, heading: false, breakBefore: false });
  const lines = blocks.map((b) => b.text).filter(Boolean);
  const dai = DAI.test(body);
  const title = (input.title ?? "").trim();
  const titleSponsored = TITLE_SPONSORED.test(title);
  if (titleSponsored && input.itemLink && /^https?:\/\//i.test(input.itemLink) && classifyUrl(input.itemLink, own).type !== "own") {
    blocks.unshift({ text: title.replace(TITLE_SPONSORED, "").trim(), links: [{ url: input.itemLink, text: "" }], heading: false, breakBefore: false });
  }
  const templates = creator.templateLines ?? new Set<string>();
  const linkDomain = (l: Link): string | null => registrableDomain(hostSafe(effectiveUrl(l, own)) ?? "");
  /** Sponsor copy on its own terms: a promo code, or a link with a sponsor / affiliate marker (vanity path, paid or
   *  sponsor UTM, affiliate network or parameters). Editorial links carry none of these. */
  const sponsorMarked = (b: Block): boolean =>
    promoCodes(b.text, hints).length > 0 ||
    b.links.some((l) => {
      const u = effectiveUrl(l, own);
      if (classifyUrl(u, own).type === "affiliate") return true;
      const s = linkSignals(u);
      return s.paidUtm || s.sponsorUtm || s.affiliateUtm || !!s.promoCode || vanityPath(u, hints);
    });

  // ---- sections
  const sections: Section[] = [];
  const sectionOf: number[] = blocks.map(() => -1);
  const assign = (s: Section) => {
    const id = sections.push(s) - 1;
    for (let k = s.start; k <= s.end; k++) if (sectionOf[k] < 0) sectionOf[k] = id;
  };
  if (titleSponsored && blocks.length) {
    const tn = cleanName(title.replace(TITLE_SPONSORED, "").trim());
    assign({ start: 0, end: blocks.length - 1, names: tn ? [tn] : [], header: title, fromTitle: true });
  }
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (isHeader(b)) {
      let end = i;
      let sawBody = false;
      let linkedBody = false;
      // Ad-copy section: the first body block is a paragraph of sponsor copy (not a "Name: …" list line), so the
      // section is that one ad. Domains its linked blocks point to are the ad's own.
      let adCopy = false;
      const adDomains = new Set<string>();
      // The section lives in the innermost container shared by the header and its first body block; leaving that
      // container ends it (sreweekly-sponsor-message, Substack callout-block, Ghost kg-cta-card).
      let container: number | null = null;
      for (let j = i + 1; j < blocks.length && j - i <= 24; j++) {
        const nb = blocks[j];
        if (nb.breakBefore && sawBody) break;
        if (container !== null && !(nb.ctx ?? []).includes(container)) break;
        if (isLabel(nb) && !listName(nb.text)) break;
        if (nb.heading && sawBody && !isHeader(nb)) break;
        if (DAI.test(nb.text) && !nb.links.length) break;
        if (CHAPTER.test(nb.text)) break;
        // "Want to sponsor this newsletter?" closes the sponsor copy (its marketplace link is not a sponsor); sponsor
        // copy ahead of it in the same block stays in the section.
        const sAt = solicitAt(nb.text);
        if (sAt >= 0) {
          if (sAt > 0 && linksBefore(nb, sAt).length) end = j;
          break;
        }
        const marked = sawBody && nb.links.length > 0 && sponsorMarked(nb);
        // Flat Substack / beehiiv bodies have no container to leave: after the sponsor copy, a long paragraph of
        // prose (with links, after a linked sponsor block; or without any link) is editorial — end the section.
        // A paragraph whose link carries a sponsor marker is the next sponsor's copy ("Our sponsors:" + paragraphs).
        if (sawBody && !marked && isProse(nb) && (linkedBody || !nb.links.length)) break;
        // After one ad, a linked block stays in the section only when it points where the ad pointed (its CTA),
        // reads as a list line or a disclosure, or carries a sponsor marker; short editorial items that follow the
        // ad ("Anthropic released a new model. Read more") end it.
        if (sawBody && adCopy && nb.links.length && !marked && !isDisclosure(nb.text) && listName(nb.text) === null && !nb.links.every((l) => adDomains.has(linkDomain(l) ?? ""))) break;
        if (sawBody && !nb.heading && nb.links.length) linkedBody = true;
        if (!nb.heading && nb.text.length > 0 && !sawBody) {
          sawBody = true;
          const h = b.ctx ?? [];
          const c = nb.ctx ?? [];
          let k = 0;
          while (k < h.length && k < c.length && h[k] === c[k]) k++;
          container = k > 0 ? h[k - 1] : null;
          if (nb.links.length) linkedBody = true;
          adCopy = nb.text.length > AD_COPY_MIN && listName(nb.text) === null;
        }
        if (sawBody && !nb.heading) for (const l of nb.links) {
          const d = linkDomain(l);
          if (d) adDomains.add(d);
        }
        end = j;
      }
      // Inline disclosure inside a long paragraph: the section is that paragraph (and a following link line).
      if (b.text.length > 90 && end > i) end = Math.min(end, i + (blocks[i + 1] && blocks[i + 1].text.length < 120 && blocks[i + 1].links.length ? 1 : 0));
      assign({ start: i, end, names: capturedNames(b.text), header: b.text });
      continue;
    }
    const tl = trailingLabelName(b.text);
    if (tl !== undefined) {
      // The label belongs to the item right above it: walk back to the nearest block with a link (≤2 blocks).
      let start = i;
      for (let j = i - 1; j >= 0 && i - j <= 2; j--) {
        if (blocks[j + 1].breakBefore) break;
        if (trailingLabelName(blocks[j].text) !== undefined) break;
        start = j;
        if (blocks[j].links.length) break;
      }
      assign({ start, end: i, names: tl ? [tl] : [], header: b.text });
      continue;
    }
    if (/\(\s*sponsor(?:ed)?\s*\)|\[\s*sponsor(?:ed)?\s*\]/i.test(b.text)) {
      const raw = b.text.replace(/\s*[([]\s*sponsor(?:ed)?\s*[)\]].*$/i, "").replace(/^.*?[:–—]\s*/, "");
      const nm = raw.split(/\s+/).length <= 3 ? cleanName(raw) : null;
      assign({ start: i, end: i, names: nm ? [nm] : [], header: b.text });
    }
  }

  // ---- chapter names ("Sponsor: ROKA")
  const chapterNames: string[] = [];
  for (const b of blocks) {
    const m = CHAPTER.exec(b.text);
    if (m?.[1]) {
      const n = cleanName(m[1]);
      if (n) chapterNames.push(n);
    }
  }

  // ---- global affiliate disclosure
  const globalAffiliate = AFFILIATE_DISCLOSURE.test(body);

  // Publisher host hints apply to every anchor with the same href (logo image + headline link).
  const hintByHref = new Map<string, string>();
  for (const b of blocks) for (const l of b.links) if (l.hostHint) hintByHref.set(l.url, l.hostHint);

  // ---- occurrences
  const occ: Occurrence[] = [];
  let prevListName: { name: string; idx: number } | null = null;
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    const sid = sectionOf[i];
    const sec = sid >= 0 ? sections[sid] : null;
    const text = b.text;
    const disclosure = isDisclosure(text);
    const affiliateHere = AFFILIATE_DISCLOSURE.test(text);
    const giftedHere = GIFTED.test(text);
    const programHere = PROGRAM.exec(text);
    const codes = promoCodes(text, hints);
    const lname = sec || disclosure ? listName(text) : null;
    const captured = disclosure ? capturedNames(text) : [];
    const template = templates.has(normaliseLine(text));
    const nameHere = lname ?? null;
    // A call for sponsors links to the creator's ad marketplace / media kit, never to a sponsor; only links ahead of
    // it in the same block can be sponsors.
    const sAt = solicitAt(text);
    const blockLinks = sAt < 0 ? b.links : linksBefore(b, sAt);

    const brandLinks: { link: Link; url: string; raw: string; forceResolve: boolean }[] = [];
    const nearNames = [...(nameHere ? [nameHere] : []), ...captured, ...(sec?.names ?? [])];
    for (const l of blockLinks) {
      const raw = effectiveUrl(l, own);
      const resolvedUrl = input.resolved?.get(raw) ?? input.resolved?.get(l.url);
      let url = resolvedUrl ?? raw;
      let cls = classifyUrl(url, own);
      let forceResolve = false;
      if (!resolvedUrl && (sec || disclosure) && (cls.type === "own" || cls.type === "shortener")) {
        const hint = l.hostHint ?? hintByHref.get(l.url);
        const hinted = hint ? `https://${hint}/` : null;
        const hc = hinted ? classifyUrl(hinted, own) : null;
        const hd = hc ? staticBrandDomain(hc) : null;
        const anchor = l.text.length <= 30 ? cleanName(l.text) : null;
        if (hinted && hc && hd && [...nearNames, ...(anchor ? [anchor] : [])].some((n) => nameMatchesDomain(n, hd))) {
          url = hinted;
          cls = hc;
        } else if (cls.type === "own" && OWN_REDIRECT.test(pathOf(url))) {
          forceResolve = true;
        }
      }
      if (!forceResolve && (cls.type === "infra" || cls.type === "own")) continue;
      brandLinks.push({ link: l, url, raw, forceResolve });
    }

    const baseNames = new Set<string>([...(nameHere ? [nameHere] : []), ...captured]);
    if (!brandLinks.length && prevListName === null && nameHere) prevListName = { name: nameHere, idx: i };

    for (const { link, url, raw, forceResolve } of brandLinks) {
      const cls = classifyUrl(url, own);
      // In a sponsor context a short anchor that is not a URL is the sponsor's name ("<a>WorkOS</a>—…").
      const anchorName = (sec || disclosure) && link.text.length <= 30 && !/[/.]\w{2,}|^https?:/i.test(link.text) ? cleanName(link.text) : null;
      const sig = mergeSignals(linkSignals(url), raw !== url ? linkSignals(raw) : null);
      const domain = forceResolve ? null : staticBrandDomain(cls);
      const needsResolve = forceResolve || cls.type === "shortener" || (cls.type === "affiliate" && cls.resolve && !domain);
      const key = domain ?? `url:${raw}`;
      const o: Occurrence = {
        key,
        domain,
        rawUrl: needsResolve ? raw : url,
        needsResolve,
        network: cls.type === "affiliate" ? cls.network : null,
        merchantKey: cls.type === "affiliate" ? cls.merchantKey ?? null : null,
        nameHint: cls.type === "affiliate" ? cls.nameHint ?? null : null,
        names: new Set([...baseNames, ...(anchorName ? [anchorName] : [])]),
        signals: new Set(["link"]),
        kinds: new Set(),
        promo: sig.promoCode ?? codes[0] ?? null,
        evidence: text,
        focus: link.text || nameHere || null,
        inSection: !!sec,
        disclosed: !!sec || disclosure,
        template,
        nameOnly: false,
        blockIdx: i,
      };
      // Lex-style: name on the previous line ("Crosby: AI law firm…" / "Go to crosby.ai/lex").
      if (!nameHere && prevListName && i - prevListName.idx <= 2 && sectionOf[prevListName.idx] === sid) {
        o.names.add(prevListName.name);
        o.evidence = `${blocks[prevListName.idx].text} ${text}`;
      }
      if (sec) o.signals.add("header_block");
      if (disclosure || sec?.fromTitle) o.signals.add("disclosure");
      if (sec?.fromTitle) o.signals.add("title_tag");
      if (sig.paidUtm) o.signals.add("utm_paid");
      else if (sig.sponsorUtm) o.signals.add("utm");
      if (o.promo) o.signals.add("promo_code");
      if (vanityPath(url, hints) || (raw !== url && vanityPath(raw, hints) && !forceResolve)) o.signals.add("vanity_path");
      if (cls.type === "affiliate" || sig.affiliateUtm) {
        o.signals.add("affiliate_network");
        o.kinds.add("affiliate");
      }
      if (affiliateHere || (globalAffiliate && cls.type === "affiliate")) {
        o.signals.add("affiliate_disclosure");
        o.kinds.add("affiliate");
      }
      if (giftedHere) o.kinds.add("gifted");
      if (programHere) o.kinds.add("program");
      if (sec && o.evidence.length < 200 && sec.start !== i && !o.evidence.includes(sec.header)) o.evidence = `${sec.header} ${o.evidence}`;
      occ.push(o);
    }
    if (brandLinks.length) prevListName = null;
    else if (nameHere) prevListName = { name: nameHere, idx: i };

    // Names with no link in this block: captured disclosure names and list names in a section.
    if (!brandLinks.length && (captured.length || (sec && nameHere))) {
      for (const n of new Set([...captured, ...(sec && nameHere ? [nameHere] : [])])) {
        occ.push({
          key: `name:${normName(n)}`,
          domain: null,
          rawUrl: null,
          needsResolve: false,
          network: null,
          merchantKey: null,
          nameHint: null,
          names: new Set([n]),
          signals: new Set([...(sec ? ["header_block"] : []), ...(disclosure ? ["disclosure"] : [])]),
          kinds: new Set([...(giftedHere ? (["gifted"] as const) : []), ...(programHere ? (["program"] as const) : [])]),
          promo: codes[0] ?? null,
          evidence: sec && sec.start !== i && !text.includes(sec.header) ? `${sec.header} ${text}` : text,
          focus: n,
          inSection: !!sec,
          disclosed: true,
          template,
          nameOnly: true,
          blockIdx: i,
        });
      }
    }
  }
  // Section header names (PRESENTED BY WIZ) and chapter names (Sponsor: ROKA) apply to the item.
  const sectionNames = sections.flatMap((s) => s.names);
  for (const n of sectionNames) {
    const sec = sections.find((s) => s.names.includes(n));
    occ.push({
      key: `name:${normName(n)}`,
      domain: null,
      rawUrl: null,
      needsResolve: false,
      network: null,
      merchantKey: null,
      nameHint: null,
      names: new Set([n]),
      signals: new Set(sec?.fromTitle ? ["header_block", "disclosure", "title_tag"] : ["header_block"]),
      kinds: new Set(),
      promo: null,
      evidence: sec ? blocks.slice(sec.start, Math.min(sec.end, sec.start + 2) + 1).map((b) => b.text).join(" ") : n,
      focus: n,
      inSection: true,
      disclosed: true,
      template: false,
      nameOnly: true,
      blockIdx: sec?.start ?? 0,
    });
  }
  for (const n of chapterNames) {
    occ.push({
      key: `name:${normName(n)}`,
      domain: null,
      rawUrl: null,
      needsResolve: false,
      network: null,
      merchantKey: null,
      nameHint: null,
      names: new Set([n]),
      signals: new Set(["chapter"]),
      kinds: new Set(),
      promo: null,
      evidence: blocks.find((b) => CHAPTER.exec(b.text)?.[1]?.includes(n))?.text ?? n,
      focus: n,
      inSection: false,
      disclosed: true,
      template: false,
      nameOnly: true,
      blockIdx: 0,
    });
  }

  // ---- creator-owned shorteners (lmg.gg, cssw.io): one host carrying several different links with different
  // anchors, none of which names that host, is a redirector — resolve each link instead of crediting the host.
  const allNames = [...sectionNames, ...chapterNames, ...occ.flatMap((o) => [...o.names])];
  const byDomain = new Map<string, Occurrence[]>();
  for (const o of occ) if (o.domain && !o.nameOnly && !o.network) byDomain.set(o.domain, [...(byDomain.get(o.domain) ?? []), o]);
  for (const [domain, list] of byDomain) {
    const paths = new Set(list.map((o) => (o.rawUrl ? o.rawUrl.replace(/[?#].*$/, "") : "")));
    const anchors = new Set(list.map((o) => normName(o.focus ?? "")).filter(Boolean));
    if (paths.size < 3 || anchors.size < 3) continue;
    if (allNames.some((n) => nameMatchesDomain(n, domain))) continue;
    if (domain.split(".")[0].length > 6) continue; // short hosts only (lmg.gg, cssw.io, df4.us)
    for (const o of list) {
      o.key = `url:${o.rawUrl}`;
      o.domain = null;
      o.needsResolve = true;
    }
  }

  // ---- merge occurrences into candidates
  type Agg = Occurrence & { occurrences: number };
  const byKey = new Map<string, Agg>();
  const mergeInto = (a: Agg, o: Occurrence) => {
    a.occurrences++;
    for (const n of o.names) a.names.add(n);
    for (const s of o.signals) a.signals.add(s);
    for (const k of o.kinds) a.kinds.add(k);
    a.promo ??= o.promo;
    a.inSection ||= o.inSection;
    a.disclosed ||= o.disclosed;
    a.template &&= o.template;
    a.nameOnly &&= o.nameOnly;
    if (!a.rawUrl && o.rawUrl) a.rawUrl = o.rawUrl;
    // Keep the strongest evidence: section / disclosure lines beat plain mentions.
    const rank = (x: Occurrence) => (x.signals.has("header_block") ? 2 : 0) + (x.signals.has("disclosure") ? 2 : 0) + (x.rawUrl ? 1 : 0) + (x.signals.has("vanity_path") ? 1 : 0);
    if (rank(o) > rank(a) && !o.nameOnly) {
      a.evidence = o.evidence;
      a.focus = o.focus;
      a.blockIdx = o.blockIdx;
    }
  };
  for (const o of occ.filter((x) => !x.nameOnly)) {
    const a = byKey.get(o.key);
    if (a) mergeInto(a, o);
    else byKey.set(o.key, { ...o, names: new Set(o.names), signals: new Set(o.signals), kinds: new Set(o.kinds), occurrences: 1 });
  }
  // Names: attach to a link candidate whose domain the name refers to; otherwise keep as name-only.
  for (const o of occ.filter((x) => x.nameOnly)) {
    const n = [...o.names][0];
    let target: Agg | undefined;
    for (const a of byKey.values()) {
      if (a.domain && nameMatchesDomain(n, a.domain)) {
        target = a;
        break;
      }
    }
    if (target) {
      const isChapter = o.signals.has("chapter");
      mergeInto(target, { ...o, nameOnly: false, rawUrl: null, evidence: target.evidence, focus: target.focus });
      target.names.add(n);
      if (isChapter) target.signals.add("chapter");
      continue;
    }
    const a = byKey.get(o.key);
    if (a) mergeInto(a, o);
    else byKey.set(o.key, { ...o, names: new Set(o.names), signals: new Set(o.signals), kinds: new Set(o.kinds), occurrences: 1 });
  }

  // ---- names written in the section text, wider evidence for short sponsor lines
  for (const a of byKey.values()) {
    const sid = sectionOf[a.blockIdx] ?? -1;
    const sec = sid >= 0 ? sections[sid] : null;
    const secText = sec ? blocks.slice(sec.start, Math.min(sec.end, sec.start + 8) + 1).map((b) => b.text).filter(Boolean).join(" ") : "";
    if (a.domain && ![...a.names].some((n) => nameMatchesDomain(n, a.domain as string))) {
      const n = nameInText(secText || a.evidence, a.domain);
      if (n) a.names.add(n);
    }
    if (sec && a.evidence.replace(sec.header, "").trim().length < 80 && secText.length > a.evidence.length) {
      a.evidence = secText;
      a.focus = pickName(a) ?? a.focus;
    }
  }

  // ---- score
  const candidates: SponsorCandidate[] = [];
  for (const a of byKey.values()) {
    const s = a.signals;
    const brandName = pickName(a);
    const nameAgrees = a.domain ? [...a.names].some((n) => nameMatchesDomain(n, a.domain as string)) : false;
    if (nameAgrees) s.add("name_match");
    let score = 10;
    if (s.has("header_block") && s.has("disclosure")) score += 55;
    else if (s.has("header_block")) score += 45;
    else if (s.has("disclosure")) score += 40;
    if (s.has("utm_paid")) score += 45;
    else if (s.has("utm")) score += 15;
    if (s.has("promo_code")) score += 15;
    if (s.has("vanity_path")) score += 15;
    if (s.has("vanity_path") && s.has("promo_code")) score += 10;
    if (s.has("chapter")) score += 10;
    if (s.has("title_tag")) score += 10;
    if (nameAgrees && s.has("disclosure")) score += 15;
    else if (nameAgrees && s.has("header_block")) score += 10;
    if (!s.has("header_block") && !s.has("disclosure") && s.has("affiliate_disclosure")) score += 35;
    if (a.blockIdx < 3 && !a.inSection && (s.has("promo_code") || s.has("vanity_path"))) score += 5;
    if (a.template) {
      s.add("template");
      score -= a.disclosed ? 10 : 30;
    }
    if (a.nameOnly) score -= 10;
    score = Math.max(0, Math.min(100, Math.round(score)));

    let kind: CandidateKind = "paid";
    const paidContext = s.has("header_block") || s.has("disclosure") || s.has("utm_paid");
    if (a.kinds.has("program")) kind = "program";
    else if (a.kinds.has("gifted") && !paidContext) kind = "gifted";
    else if (a.kinds.has("affiliate") && !(s.has("header_block") || s.has("utm_paid") || (s.has("disclosure") && !s.has("affiliate_disclosure")))) kind = "affiliate";

    candidates.push({
      key: a.key,
      domain: a.domain,
      brandName,
      kind,
      signals: [...s].sort(),
      confidence: score,
      evidence: snippet(a.evidence, a.focus ?? brandName, 280),
      linkUrl: a.rawUrl ? cleanUrl(a.rawUrl) : null,
      rawUrl: a.rawUrl,
      promoCode: a.promo,
      needsResolve: a.needsResolve,
      network: a.network,
      merchantKey: a.merchantKey,
      nameHint: a.nameHint,
      disclosed: a.disclosed,
    });
  }
  candidates.sort((x, y) => y.confidence - x.confidence);
  return { candidates, dai, hasSponsorContext: sections.length > 0 || candidates.some((c) => c.disclosed), lines };
}

function pickName(a: { names: Set<string>; domain: string | null; nameHint: string | null }): string | null {
  const names = [...a.names];
  if (a.domain) {
    const agree = names.find((n) => nameMatchesDomain(n, a.domain as string));
    if (agree) return agree;
  }
  if (names.length === 1 && !a.domain) return names[0];
  if (a.nameHint) return a.nameHint;
  return a.domain ? null : names[0] ?? null;
}
