/**
 * Program page term extraction — pure. Input: the HTML of a brand's creator / affiliate / ambassador page. Output:
 * only terms the page itself states (commission %, months, cookie days, CPM, per-sale / per-lead, flat fees,
 * follower minimum, apply link, open / closed / waitlist), each with the sentence it came from. Nothing is inferred
 * beyond the page: a field the page does not state stays null ("Terms not stated" on the card).
 */
import { firstElementText, htmlToBlocks, sha1, stripElements, stripElementsWhere, stripTags } from "./text";

export type ProgramKind = "creator_paid" | "cpm_campaign" | "affiliate" | "ambassador" | "ugc" | "credits_only";
export type PayModel = "flat_fee" | "cpm" | "rev_share" | "cpa" | "cpl" | "product_only" | "hybrid" | "unknown";
export type ProgramStatus = "open" | "closed" | "waitlist" | "invite_only" | "unknown";

export interface ProgramTerms {
  title: string | null;
  kind: ProgramKind;
  payModel: PayModel;
  payMin: number | null;
  payMax: number | null;
  commissionPct: number | null;
  commissionMonths: number | null;
  cookieDays: number | null;
  cpmUsd: number | null;
  cpaUsd: number | null;
  capPerPostUsd: number | null;
  minAudience: number | null;
  platforms: string[];
  applyUrl: string | null;
  contactEmail: string | null;
  status: ProgramStatus;
  /** Field → the sentence it was read from (≤200 chars). */
  evidence: Record<string, string>;
}

/** Fields compared for change detection (program_changes) and shown on cards. */
export const TERM_FIELDS = ["payModel", "payMin", "payMax", "commissionPct", "commissionMonths", "cookieDays", "cpmUsd", "cpaUsd", "capPerPostUsd", "minAudience", "status", "applyUrl"] as const;

/** A cookie / consent / newsletter-signup box (by its id or class). */
const CONSENT_BOX = /\b(?:id|class)\s*=\s*["'][^"']{0,300}?(?:cookie|consent|gdpr|onetrust|newsletter-signup)/i;

/** Visible main text: drops script/style/nav/header/footer/aside/forms and cookie banners. */
export function mainText(html: string): { text: string; links: { url: string; text: string }[]; title: string | null } {
  // Linear passes only (tokenizer walks, bounded quantifiers): page HTML is untrusted input.
  const title = firstElementText(html, "title");
  const stripped = stripElementsWhere(
    stripElements(html.replace(/<!doctype[^>]{0,500}>/gi, " "), ["head", "script", "style", "noscript", "svg", "template", "iframe", "nav", "header", "footer", "aside", "form"]),
    "div",
    (attrs) => CONSENT_BOX.test(attrs),
  );
  const blocks = htmlToBlocks(stripped);
  const links = blocks.flatMap((b) => b.links);
  return { text: blocks.map((b) => b.text).filter(Boolean).join("\n"), links, title: title ? stripTags(title).slice(0, 200) : null };
}

/** Role local parts we keep (the same list seeds.ts accepts); named people's addresses are never stored. */
const ROLE_LOCAL = /^(?:partnerships?|partners|creators?|affiliates?|influencers?|ambassadors?|collabs?|sponsorships?|marketing)$/i;

/**
 * The first role address (partnerships@, creators@ …) on the page: whole addresses only, so "jane.partners@x.com"
 * or "sam-marketing@x.com" (a named person) is never cut down to a role address.
 */
export function roleEmail(text: string): string | null {
  for (const m of text.matchAll(/[a-z0-9._%+-]{1,64}@[a-z0-9-]{1,63}(?:\.[a-z0-9-]{1,63}){0,4}\.[a-z]{2,24}/gi)) {
    const before = m.index > 0 ? text[m.index - 1] : "";
    if (before && /[a-z0-9._%+-]/i.test(before)) continue; // local part longer than we read: not a role address
    const local = m[0].slice(0, m[0].indexOf("@"));
    if (ROLE_LOCAL.test(local)) return m[0].toLowerCase();
  }
  return null;
}

/** One line for the page hash: digits KEPT (a 30% → 25% change must change the hash), case / spacing / URL query /
 *  clock-and-calendar noise ("Updated 3 minutes ago", "Dec 19, 2026", "2026-12-19") removed. */
export function hashLine(s: string): string {
  return s
    .toLowerCase()
    .replace(/(https?:\/\/[^\s?#]+)[?#][^\s]*/g, "$1")
    .replace(/\b\d{4}-\d{2}-\d{2}(?:t[\d:.]+z?)?\b/g, " ")
    .replace(/\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(?:st|nd|rd|th)?,?\s+\d{4}\b/g, " ")
    .replace(/\b\d{1,2}:\d{2}(?::\d{2})?\s*(?:am|pm)?\b/g, " ")
    .replace(/\b(?:updated\s+)?\d+\s+(?:seconds?|minutes?|hours?|days?)\s+ago\b/g, " ")
    .replace(/[^\p{L}\p{N}%$.,/\s-]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Hash of the normalised main text (see hashLine); copyright lines dropped. */
export function contentHash(text: string): string {
  const norm = text
    .split("\n")
    .filter((l) => !/^\s*(?:©|\(c\)|copyright\b)/i.test(l))
    .map(hashLine)
    .filter((l) => l.length > 2)
    .join("\n");
  return sha1(norm);
}

function sentenceAround(text: string, index: number, len: number): string {
  const start = Math.max(0, text.lastIndexOf("\n", index) + 1, index - 120);
  let end = text.indexOf("\n", index + len);
  if (end < 0 || end - index > 160) end = Math.min(text.length, index + len + 100);
  return text.slice(start, end).replace(/\s+/g, " ").trim().slice(0, 200);
}

function num(s: string): number {
  return Number(s.replace(/,/g, ""));
}

function money(s: string): number | null {
  const m = /([\d.,]+)\s*(k|K)?/.exec(s);
  if (!m) return null;
  const n = num(m[1]) * (m[2] ? 1000 : 1);
  return Number.isFinite(n) ? n : null;
}

const PLATFORM_WORDS: [string, RegExp][] = [
  ["youtube", /\byoutube\b|\byt shorts\b/i],
  ["tiktok", /\btiktok\b/i],
  ["instagram", /\binstagram\b|\breels\b/i],
  ["podcast", /\bpodcast(?:s|ers)?\b/i],
  ["newsletter", /\bnewsletters?\b/i],
  ["twitch", /\btwitch\b/i],
  ["blog", /\bblog(?:s|gers)?\b/i],
];

export function extractTerms(html: string, pageUrl: string): ProgramTerms {
  const { text, links, title } = mainText(html);
  const ev: Record<string, string> = {};
  const t = text;

  const find = (field: string, re: RegExp): RegExpExecArray | null => {
    const m = re.exec(t);
    if (m) ev[field] = sentenceAround(t, m.index, m[0].length);
    return m;
  };

  // Commission: "30% recurring commission", "earn 50% of every payment", "22% for the first 12 months".
  let commissionPct: number | null = null;
  const cm =
    find("commissionPct", /(?:up\s+to\s+|earn\s+(?:up\s+to\s+)?)?(?<![\d.])(\d{1,2}(?:\.\d{1,2})?)\s?%\s*(?:recurring\s+|lifetime\s+|one[-\s]time\s+)?(?:commission|rev(?:enue)?[\s-]?share|cut|of\s+(?:each|every|all|the|their)?\s*(?:first\s+|year[-\s]one\s+|first[-\s]year\s+)?(?:sales?|payments?|revenue|subscriptions?|purchases?|orders?|referred)|on\s+(?:each|every|all)\s+(?:sales?|payments?|purchases?))/i) ??
    find("commissionPct", /commission(?:\s+rate)?\s*(?:of|:|is)?\s*(?:up\s+to\s+)?(?<![\d.])(\d{1,2}(?:\.\d{1,2})?)\s?%/i);
  if (cm) {
    const v = Number(cm[1]);
    if (v > 0 && v <= 100) commissionPct = v;
  }
  let commissionMonths: number | null = null;
  if (commissionPct !== null && cm) {
    // Duration only from the commission's own phrase (a "12 months" elsewhere on the page is usually a testimonial).
    const win = t.slice(cm.index, cm.index + cm[0].length + 90).split("\n")[0];
    const mm = /(?:for\s+(?:the\s+)?(?:first\s+)?|up\s+to\s+)(\d{1,2})\s+months|(\d{1,2})[-\s]months?\s+(?:of\s+)?(?:recurring|commission|payouts?)/i.exec(win);
    if (mm) commissionMonths = Number(mm[1] ?? mm[2]);
    else if (/for\s+(?:the\s+)?(?:first|entire)\s+year|(?:first[-\s]year|year[-\s]one)\s+(?:revenue|commission|payments?)|for\s+12[-\s]months?|(?:through|for)\s+(?:the\s+)?first\s+year/i.test(win)) commissionMonths = 12;
    else if (/(?:of\s+(?:the\s+|a\s+|their\s+)?(?:customer's\s+|referral's\s+)?first\s+month|first\s+month's)/i.test(win)) commissionMonths = 1;
    if (commissionMonths !== null) ev.commissionMonths = ev.commissionPct;
  }
  let cookieDays: number | null = null;
  const ck = find("cookieDays", /(\d{1,3})[-\s]?days?\s+(?:cookie|attribution|referral|tracking|click)(?:\s+(?:window|period|duration|life))?|cookie\s*(?:duration|window|life|length|period)?\s*(?:of|:|is|lasts)?\s*(\d{1,3})\s*days/i);
  if (ck) cookieDays = Number(ck[1] ?? ck[2]);

  // CPM: "$1.50 per 1,000 views", "$3 CPM", "CPM of $2".
  let cpmUsd: number | null = null;
  const cp =
    find("cpmUsd", /\$\s?(\d+(?:\.\d{1,2})?)\s*(?:per|\/|for\s+every)\s*(?:1,?000|1k|one\s+thousand|thousand)\s+views/i) ??
    find("cpmUsd", /\$\s?(\d+(?:\.\d{1,2})?)\s*(?:cpm|rpm)\b/i) ??
    find("cpmUsd", /\b(?:cpm|rpm)\s*(?:of|:|is)?\s*\$\s?(\d+(?:\.\d{1,2})?)/i);
  if (cp) cpmUsd = Number(cp[1]);
  // Pay-per-view programs that state the model but not the rate ("get paid per 1,000 views", "paid on views").
  const viewPaid = cp ? null : find("payModel", /\b(?:get\s+)?paid\s+(?:per\s+(?:1,?000|1k|thousand)\s+views|on\s+views|for\s+(?:the\s+)?views)|\bearn\s+(?:rewards\s+|money\s+)?based\s+on\s+(?:your\s+)?views/i);

  // Per sale / lead: "$25 per sale", "$20 for every qualified signup", "$85 per referral".
  let cpaUsd: number | null = null;
  let leadBased = false;
  const ca = find("cpaUsd", /\$\s?(\d+(?:\.\d{1,2})?)\s*(?:per|for\s+(?:each|every))\s+(?:new\s+|qualified\s+|paid\s+|successful\s+|paying\s+|activated\s+|first[-\s]time\s+)?(sale|purchase|order|customer|subscriber|signup|sign-up|sign\s+up|lead|referral|user|conversion|install|trial)s?\b/i);
  if (ca) {
    cpaUsd = Number(ca[1]);
    leadBased = /lead|sign|user|install|trial/i.test(ca[2]);
  }

  // Flat fee ranges per deliverable: "$500–$2,000 per video", "earn up to $1,000 per post".
  let payMin: number | null = null;
  let payMax: number | null = null;
  const ff = find("payMin", /\$\s?([\d,]+(?:\.\d+)?\s*[kK]?)\s*(?:-|–|—|to)\s*\$\s?([\d,]+(?:\.\d+)?\s*[kK]?)\s*(?:per|\/|for\s+(?:a|each|every))\s*(?:video|post|reel|short|integration|deliverable|piece|campaign|month)/i);
  if (ff) {
    payMin = money(ff[1]);
    payMax = money(ff[2]);
    ev.payMax = ev.payMin;
  } else {
    const fu = find("payMax", /(?:up\s+to|earn)\s+\$\s?([\d,]+(?:\.\d+)?\s*[kK]?)\s*(?:per|\/|for\s+(?:a|each|every))\s*(?:video|post|reel|short|integration|deliverable|piece)/i);
    if (fu) payMax = money(fu[1]);
  }
  let capPerPostUsd: number | null = null;
  const cap = find("capPerPostUsd", /(?:max(?:imum)?|cap(?:ped)?|up\s+to)(?:\s+(?:lifetime\s+)?(?:payout|earnings?))?\s+(?:of\s+|at\s+)?\$\s?([\d,]+)\s*(?:per|\/)\s*(?:video|post|clip|submission)/i);
  if (cap) capPerPostUsd = money(cap[1]);

  // Audience minimum: "at least 5,000 followers", "minimum of 10k subscribers", "1K+ followers".
  let minAudience: number | null = null;
  // A number only counts next to a requirement cue ("YouTuber with 1M+ subscribers" in a testimonial does not).
  const ma =
    find("minAudience", /(?:at\s+least|minimum(?:\s+of)?|min\.?|requires?|required|must\s+have|need\s+(?:to\s+have\s+)?|eligible\s+with)\s+(?:of\s+)?([\d,.]+)\s*(k|m|K|M)?\+?\s*(?:followers|subscribers|subs|audience|listeners|readers|monthly\s+(?:views|listeners))/i) ??
    find("minAudience", /\b(?:creators|those|anyone|accounts?|channels?|influencers|you)\s+with\s+(?:at\s+least\s+|over\s+|more\s+than\s+|a\s+minimum\s+of\s+)?([\d,.]+)\s*(k|m|K|M)?\+?\s*(?:followers|subscribers|subs|listeners|readers)/i);
  if (ma) {
    const base = num(ma[1]);
    const mult = /m/i.test(ma[2] ?? "") ? 1_000_000 : /k/i.test(ma[2] ?? "") ? 1_000 : 1;
    const v = Math.round(base * mult);
    if (v >= 100 && v <= 50_000_000) minAudience = v;
  }

  // Status.
  let status: ProgramStatus = "unknown";
  const closed = find("status", /(?:program|applications?|enrol(?:l)?ment|sign[-\s]?ups?)\s+(?:is|are)\s+(?:currently\s+|now\s+|temporarily\s+)?(?:closed|paused|on\s+hold|not\s+open)|(?:not|no\s+longer)\s+(?:currently\s+)?accepting\s+(?:new\s+)?(?:applications|partners|affiliates|creators|ambassadors|members)|(?:program|we)\s+(?:has|have)\s+(?:been\s+)?(?:paused|closed|discontinued|sunset)/i);
  const waitlist = !closed && find("status", /join\s+(?:the|our)\s+wait(?:ing)?[-\s]?list|added\s+to\s+(?:the|our)\s+wait(?:ing)?[-\s]?list/i);
  const invite = !closed && !waitlist && find("status", /(?:invite|invitation)[-\s]only|by\s+invitation\s+only/i);
  // Apply link: the best-scoring anchor. "Apply" / "become an affiliate" text or an application host wins; generic
  // "get started" / "sign up" only counts when the URL itself looks like an application; product pages never do.
  let applyUrl: string | null = null;
  let best = 0;
  for (const l of links) {
    if (l.text.length > 60) continue;
    let u: URL;
    try {
      u = new URL(l.url, pageUrl);
    } catch {
      continue;
    }
    if (u.protocol !== "https:" && u.protocol !== "http:") continue;
    if (/x{4,}|your[-_]?(?:id|code)|example/i.test(u.search)) continue; // sample referral links in docs
    if (/^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(?:pricing|plans|login|log-in|signin|sign-in|contact|contact-us|download)\b/i.test(u.pathname)) continue;
    const strongText = /\bapply\b|\bbecome\s+an?\s+(?:affiliate|partner|creator|ambassador|fellow)|\bjoin\s+(?:the|our)\s+(?:affiliate|partner|creator|ambassador|community)\b|\bjoin\s+(?:now|today)\b/i.test(l.text);
    const weakText = /\b(?:join|sign\s*up|get\s+started|register|start\s+earning)\b/i.test(l.text);
    if (!strongText && !weakText) continue;
    const appUrl =
      /(?:^|\.)(?:impact\.com|impactradius\.com|partnerstack\.com|partnerize\.com|dub\.co|typeform\.com|forms\.gle|tally\.so|airtable\.com)$/i.test(u.hostname) ||
      /^(?:affiliates?|partners?|creators?|ambassadors?)\./i.test(u.hostname) ||
      /docs\.google\.com$/i.test(u.hostname) && /\/forms\//.test(u.pathname) ||
      /(?:apply|application|affiliate|partner|creator|ambassador|signup)/i.test(u.pathname + u.search);
    const score = (strongText ? 3 : 1) + (appUrl ? 2 : 0);
    if (score >= 3 && score > best) {
      best = score;
      applyUrl = u.toString();
      ev.applyUrl = l.text.slice(0, 120);
    }
  }
  if (closed) status = "closed";
  else if (waitlist) status = "waitlist";
  else if (invite) status = "invite_only";
  else if (applyUrl || /\bapply\s+(?:now|today|here)\b/i.test(t)) {
    status = "open";
    ev.status ??= ev.applyUrl ?? "apply";
  }

  // Product / credits only.
  // Only explicit statements ("not a paid role", "you'll receive free credits"); "downgrades to a free plan" is not one.
  const productOnly =
    /\bnot\s+a\s+paid\s+(?:role|position|program)\b|\b(?:you(?:'ll|\s+will)?\s+(?:get|receive)|in\s+exchange\s+for|rewarded\s+with|members?\s+(?:gets?|receives?))\s+(?:a\s+)?(?:free|complimentary)\s+(?:access|credits|subscription|plan|products?)\b|\bcredits?\s+(?:instead\s+of\s+(?:cash|payment)|only)\b/i.exec(t) ??
    // Brand-named perks ("receives a complimentary Max plan", "Free Manus credits throughout", "A full Higgsfield plan renewed").
    /\b(?:[Rr]eceives?|[Gg]ets?)\s+(?:a\s+)?(?:free|complimentary)\s+[A-Z][\w+-]*\s+(?:plan|subscription|credits)\b|\b(?:[Ff]ree|[Cc]omplimentary|[Ee]xtra|[Mm]onthly)\s+(?:[A-Z][\w-]*\s+)?credits\s+(?:throughout|every|each|for)\b|\b[Ff]ull\s+[A-Z][\w-]*\s+plan\s+(?:renewed|that\s+renews)\b/.exec(t);

  const models: PayModel[] = [];
  if (commissionPct !== null) models.push("rev_share");
  if (cpmUsd !== null || viewPaid) models.push("cpm");
  if (cpaUsd !== null) models.push(leadBased ? "cpl" : "cpa");
  if (payMin !== null || payMax !== null) models.push("flat_fee");
  let payModel: PayModel = models.length > 1 ? "hybrid" : models[0] ?? "unknown";
  if (payModel === "unknown" && productOnly) {
    payModel = "product_only";
    ev.payModel = sentenceAround(t, productOnly.index, productOnly[0].length);
  }

  const lower = `${title ?? ""} ${pageUrl}`.toLowerCase();
  let kind: ProgramKind = "creator_paid";
  if (cpmUsd !== null || viewPaid) kind = "cpm_campaign";
  else if (/ambassador/.test(lower) && commissionPct === null) kind = payModel === "product_only" ? "credits_only" : "ambassador";
  else if (/\bugc\b/.test(lower)) kind = "ugc";
  else if (commissionPct !== null || cookieDays !== null || /affiliate|referral|partner-program|partners\/affiliates/.test(lower)) kind = "affiliate";
  else if (payModel === "product_only") kind = "credits_only";

  const platforms = PLATFORM_WORDS.filter(([, re]) => re.test(t)).map(([p]) => p);
  const email = roleEmail(t);

  return {
    title,
    kind,
    payModel,
    payMin,
    payMax,
    commissionPct,
    commissionMonths,
    cookieDays,
    cpmUsd,
    cpaUsd,
    capPerPostUsd,
    minAudience,
    platforms,
    applyUrl,
    contactEmail: email,
    status,
    evidence: ev,
  };
}

/** True when a page reads like a program page (used by discovery against soft-404s and unrelated pages). */
export function looksLikeProgramPage(terms: ProgramTerms, text: string): { program: boolean; confident: boolean } {
  const kw = /\b(?:affiliate|ambassador|creator\s+(?:program|partner|partnership|fund)|creative\s+partners?\s+program|partner\s+program|influencer\s+program|referral\s+program|commission|creators?\s+program|fellow(?:s|ship)?\s+program)\b/i.test(text);
  const hasTerms =
    terms.payModel !== "unknown" || terms.cookieDays !== null || terms.minAudience !== null || terms.status === "closed" || terms.status === "waitlist" || terms.status === "invite_only";
  return { program: kw && (hasTerms || terms.applyUrl !== null), confident: kw && hasTerms && terms.status !== "unknown" && terms.applyUrl !== null };
}

/** Field-by-field diff of two term sets (only fields the new page states, plus status). */
export function diffTerms(before: Partial<Record<(typeof TERM_FIELDS)[number], unknown>>, after: ProgramTerms): string[] {
  const changed: string[] = [];
  for (const f of TERM_FIELDS) {
    const a = after[f];
    const b = before[f] ?? null;
    if (a === null || a === undefined || (f === "status" && a === "unknown") || (f === "payModel" && a === "unknown")) continue;
    if (String(a) !== String(b)) changed.push(f);
  }
  return changed;
}

/** The headline public payout figure for event filters (USD), or null. */
export function headlinePayout(t: Pick<ProgramTerms, "payMax" | "payMin" | "cpaUsd" | "capPerPostUsd">): number | null {
  return t.payMax ?? t.payMin ?? t.cpaUsd ?? t.capPerPostUsd ?? null;
}
