"use client";
/**
 * FlowGlance's browser API: fw('event', name, props) for named events and fw('identify', { userRef, email }) for who
 * the visitor is. Calls made before the snippet has loaded wait in fw.q, which the snippet replays — unless analytics
 * turn out not to be allowed (see components/site/Consent.tsx), in which case the queue is dropped unsent.
 *
 * The two once-per-session calls (identify, ai_source) are not fired into that queue blindly: they wait until this
 * page knows analytics may run (releaseAnalytics → ANALYTICS_ON_EVENT), so a visitor who has to be asked first and
 * then clicks Accept still gets them in the same visit, without a reload. Nothing about them is stored before that.
 */
import { choiceFrom } from "@/lib/consent";

type Fw = ((...args: unknown[]) => void) & { q?: unknown[][] };
type W = { fw?: Fw; __pwNoAnalytics?: boolean; __pwAiPending?: PendingAiSource | null };

/** Fired on window whenever analytics become allowed on this page (the consent check passed, Accept, or Turn on). */
export const ANALYTICS_ON_EVENT = "pw:analytics-on";

function fw(): Fw {
  const w = window as unknown as W;
  if (!w.fw) {
    const stub: Fw = (...args: unknown[]) => {
      const q = (stub.q ??= []);
      if (q.length < 100) q.push(args);
    };
    w.fw = stub;
  }
  return w.fw;
}

/** Declined, or still waiting for an answer in a region that asks first: nothing is queued or sent. */
function blocked(): boolean {
  return (window as unknown as W).__pwNoAnalytics === true || (typeof document !== "undefined" && choiceFrom(document.cookie) === "declined");
}

/** Stop analytics on this page: drop whatever waited for the snippet and refuse new calls. */
export function holdAnalytics() {
  const w = window as unknown as W;
  w.__pwNoAnalytics = true;
  if (w.fw?.q) w.fw.q.length = 0;
}

/** Analytics may run on this page: the consent check (or the visitor) said yes and nothing turned them off since. */
export function analyticsOn(): boolean {
  return (window as unknown as W).__pwNoAnalytics === false && !blocked();
}

export function releaseAnalytics() {
  (window as unknown as W).__pwNoAnalytics = false;
  try {
    window.dispatchEvent(new Event(ANALYTICS_ON_EVENT));
  } catch {
    /* analytics never breaks the page */
  }
}

/**
 * A named business event (follow_added, rule_saved, push_enabled, checkout_started, ai_source…). Two names are the
 * analytics tool's own conversion events and keep its shape: `purchase` ({amount in cents, currency, item, id}) and
 * `unlock`; both fire once, from the checkout success page, only after the server verified the payment.
 */
export function track(event: string, props?: Record<string, unknown>) {
  try {
    if (!blocked()) fw()("event", event, props);
  } catch {
    /* analytics never breaks the page */
  }
}

/** Ties this browser's journey to the signed-in account. True when the call was handed to FlowGlance. */
export function identify(userRef: string, email: string): boolean {
  try {
    if (blocked()) return false;
    fw()("identify", { userRef, email });
    return true;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ AI-assistant visitors */

/**
 * Assistants that send people to sites, by referrer host and by utm_source value. ChatGPT adds
 * utm_source=chatgpt.com to the links it cites; most others only show up as a referrer (and many send none at all,
 * which no browser-side code can see). Canonical names are what FlowGlance receives.
 */
const AI_REFERRERS: [RegExp, string][] = [
  [/(^|\.)chatgpt\.com$/, "chatgpt"],
  [/(^|\.)chat\.openai\.com$/, "chatgpt"],
  [/(^|\.)perplexity\.ai$/, "perplexity"],
  [/(^|\.)claude\.ai$/, "claude"],
  [/(^|\.)gemini\.google\.com$/, "gemini"],
  [/(^|\.)bard\.google\.com$/, "gemini"],
  [/(^|\.)aistudio\.google\.com$/, "gemini"],
  [/(^|\.)notebooklm\.google\.com$/, "notebooklm"],
  [/(^|\.)copilot\.microsoft\.com$/, "copilot"],
  [/(^|\.)copilot\.cloud\.microsoft$/, "copilot"],
  [/(^|\.)you\.com$/, "you"],
  [/(^|\.)phind\.com$/, "phind"],
  [/(^|\.)poe\.com$/, "poe"],
  [/(^|\.)chat\.mistral\.ai$/, "mistral"],
  [/(^|\.)chat\.deepseek\.com$/, "deepseek"],
  [/(^|\.)meta\.ai$/, "meta-ai"],
  [/(^|\.)grok\.com$/, "grok"],
  [/(^|\.)pi\.ai$/, "pi"],
  [/(^|\.)kimi\.(?:com|moonshot\.cn)$/, "kimi"],
  [/(^|\.)chat\.qwen\.ai$/, "qwen"],
  [/(^|\.)felo\.ai$/, "felo"],
  [/(^|\.)iask\.ai$/, "iask"],
  [/(^|\.)komo\.ai$/, "komo"],
  [/(^|\.)andisearch\.com$/, "andi"],
];

const AI_UTM: [RegExp, string][] = [
  [/^(?:chatgpt(?:\.com)?|chat\.openai\.com|openai)$/, "chatgpt"],
  [/^perplexity(?:\.ai)?$/, "perplexity"],
  [/^claude(?:\.ai)?$|^anthropic$/, "claude"],
  [/^(?:gemini|bard)(?:\.google\.com)?$/, "gemini"],
  [/^copilot(?:\.microsoft\.com)?$/, "copilot"],
  [/^you(?:\.com)?$/, "you"],
  [/^phind(?:\.com)?$/, "phind"],
  [/^poe(?:\.com)?$/, "poe"],
  [/^mistral(?:\.ai)?$|^lechat$/, "mistral"],
  [/^deepseek(?:\.com)?$/, "deepseek"],
  [/^meta(?:\.ai|-ai)$/, "meta-ai"],
  [/^grok(?:\.com)?$/, "grok"],
];

export interface AiSource {
  source: string;
  via: "utm" | "referrer";
  /** The raw utm_source value or referrer host, for debugging the mapping. */
  raw: string;
}

/** The AI assistant a landing came from, if any. `search` is location.search, `referrer` document.referrer. */
export function aiSourceFrom(search: string, referrer: string, ownHost = ""): AiSource | null {
  let utm = "";
  try {
    utm = (new URLSearchParams(search).get("utm_source") ?? "").trim().toLowerCase();
  } catch {
    /* malformed query */
  }
  if (utm) {
    for (const [re, name] of AI_UTM) if (re.test(utm)) return { source: name, via: "utm", raw: utm.slice(0, 60) };
  }
  if (referrer) {
    let host = "";
    try {
      host = new URL(referrer).hostname.toLowerCase().replace(/^www\./, "");
    } catch {
      return null;
    }
    if (!host || (ownHost && host === ownHost.toLowerCase().replace(/^www\./, ""))) return null;
    for (const [re, name] of AI_REFERRERS) if (re.test(host)) return { source: name, via: "referrer", raw: host };
  }
  return null;
}

export const AI_SESSION_KEY = "pw_ai_source";

interface PendingAiSource extends AiSource {
  landing: string;
}

/**
 * Once per browser session, on the landing page: an `ai_source` event with the assistant that sent the visitor.
 * The landing is read on the first page load (where the referrer and utm_source are) and held in memory until
 * analytics may run; then it is sent and marked in sessionStorage, so client-side navigation and reloads never count
 * it twice. A visitor asked for consent who accepts later in the visit is still attributed (flushAiSource runs on
 * ANALYTICS_ON_EVENT); one who never accepts leaves nothing behind.
 */
export function captureAiSource() {
  try {
    if (sessionStorage.getItem(AI_SESSION_KEY)) return;
    const w = window as unknown as W;
    if (w.__pwAiPending === undefined) {
      const hit = aiSourceFrom(location.search, document.referrer, location.hostname);
      w.__pwAiPending = hit ? { ...hit, landing: location.pathname } : null;
    }
    flushAiSource();
  } catch {
    /* storage blocked: skip rather than risk counting every page */
  }
}

/** Sends the held landing attribution once analytics may run (no-op before that, and after it was sent). */
export function flushAiSource() {
  try {
    const w = window as unknown as W;
    if (w.__pwAiPending === undefined || !analyticsOn()) return;
    if (sessionStorage.getItem(AI_SESSION_KEY)) return;
    const hit = w.__pwAiPending;
    sessionStorage.setItem(AI_SESSION_KEY, hit ? hit.source : "-");
    if (hit) track("ai_source", { source: hit.source, via: hit.via, raw: hit.raw, landing: hit.landing });
  } catch {
    /* storage blocked: skip rather than risk counting every page */
  }
}
