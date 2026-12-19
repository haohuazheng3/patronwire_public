import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AI_SESSION_KEY, ANALYTICS_ON_EVENT, analyticsOn, captureAiSource, flushAiSource, holdAnalytics, identify, releaseAnalytics } from "@/lib/track";

/**
 * identify and ai_source in a region that asks first: nothing goes out (or is marked as sent) before Accept, and
 * both go out right after Accept in the same visit — no reload.
 */

type Win = EventTarget & { fw?: ((...a: unknown[]) => void) & { q?: unknown[][] }; __pwNoAnalytics?: boolean; __pwAiPending?: unknown };

let win: Win;
let store: Map<string, string>;
const doc = { cookie: "", referrer: "" };

beforeEach(() => {
  win = new EventTarget() as Win;
  store = new Map();
  doc.cookie = "";
  doc.referrer = "https://chatgpt.com/";
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", doc);
  vi.stubGlobal("location", { search: "?utm_source=chatgpt.com", hostname: "patronwire.com", pathname: "/brands/notion" });
  vi.stubGlobal("sessionStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  });
});
afterEach(() => vi.unstubAllGlobals());

const queued = () => win.fw?.q ?? [];

describe("ask-first region (EU/UK/CH/unknown)", () => {
  it("holds ai_source and identify until Accept, then sends both in the same visit", () => {
    // Analytics.tsx wiring: flush on ANALYTICS_ON_EVENT.
    win.addEventListener(ANALYTICS_ON_EVENT, flushAiSource);
    captureAiSource(); // landing effect, before the consent check
    holdAnalytics(); // Consent: no choice yet in an ask region → banner
    captureAiSource();
    expect(analyticsOn()).toBe(false);
    expect(identify("user_1", "m@example.com")).toBe(false);
    expect(queued()).toHaveLength(0);
    expect(store.has(AI_SESSION_KEY)).toBe(false); // nothing marked (or stored) before consent

    // Accept: setAnalyticsChoice("granted") writes the cookie, then apply(true) → releaseAnalytics().
    doc.cookie = "pw_consent=granted";
    releaseAnalytics();
    expect(analyticsOn()).toBe(true);
    expect(identify("user_1", "m@example.com")).toBe(true);
    expect(queued()).toEqual([
      ["event", "ai_source", { source: "chatgpt", via: "utm", raw: "chatgpt.com", landing: "/brands/notion" }],
      ["identify", { userRef: "user_1", email: "m@example.com" }],
    ]);
    expect(store.get(AI_SESSION_KEY)).toBe("chatgpt");
  });

  it("Decline keeps everything unsent", () => {
    win.addEventListener(ANALYTICS_ON_EVENT, flushAiSource);
    captureAiSource();
    holdAnalytics();
    doc.cookie = "pw_consent=declined";
    holdAnalytics();
    flushAiSource();
    expect(queued()).toHaveLength(0);
    expect(store.size).toBe(0);
  });
});

describe("default region", () => {
  it("sends ai_source once per session as soon as the consent check passes", () => {
    win.addEventListener(ANALYTICS_ON_EVENT, flushAiSource);
    captureAiSource(); // mounts before the consent check: held
    expect(queued()).toHaveLength(0);
    releaseAnalytics(); // Consent: allowed by default
    captureAiSource(); // a later page load in the same session
    releaseAnalytics();
    expect(queued().filter((c) => c[1] === "ai_source")).toHaveLength(1);
  });

  it("marks a non-AI landing so later pages are not attributed", () => {
    doc.referrer = "https://news.ycombinator.com/";
    vi.stubGlobal("location", { search: "", hostname: "patronwire.com", pathname: "/" });
    releaseAnalytics();
    captureAiSource();
    expect(store.get(AI_SESSION_KEY)).toBe("-");
    expect(queued()).toHaveLength(0);
  });
});
