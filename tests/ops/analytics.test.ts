import { describe, expect, it } from "vitest";
import { aiSourceFrom } from "@/lib/track";
import { analyticsAllowed, choiceFrom, consentRequiredForTimeZone, regionFor } from "@/lib/consent";

describe("AI-assistant attribution", () => {
  it("reads utm_source first (ChatGPT tags its citations)", () => {
    expect(aiSourceFrom("?utm_source=chatgpt.com", "")).toEqual({ source: "chatgpt", via: "utm", raw: "chatgpt.com" });
    expect(aiSourceFrom("?utm_source=Perplexity", "")).toMatchObject({ source: "perplexity", via: "utm" });
    expect(aiSourceFrom("?utm_source=claude.ai&utm_medium=referral", "")).toMatchObject({ source: "claude" });
  });

  it("falls back to the referrer host", () => {
    const cases: [string, string][] = [
      ["https://chatgpt.com/", "chatgpt"],
      ["https://chat.openai.com/c/abc", "chatgpt"],
      ["https://www.perplexity.ai/search?q=x", "perplexity"],
      ["https://claude.ai/chat/1", "claude"],
      ["https://gemini.google.com/app", "gemini"],
      ["https://copilot.microsoft.com/", "copilot"],
      ["https://you.com/search?q=x", "you"],
      ["https://www.phind.com/search", "phind"],
    ];
    for (const [ref, source] of cases) expect(aiSourceFrom("", ref), ref).toMatchObject({ source, via: "referrer" });
  });

  it("ignores ordinary traffic, our own host and junk", () => {
    expect(aiSourceFrom("?utm_source=newsletter", "https://www.google.com/")).toBeNull();
    expect(aiSourceFrom("", "https://patronwire.com/brands", "patronwire.com")).toBeNull();
    expect(aiSourceFrom("", "not a url")).toBeNull();
    expect(aiSourceFrom("", "")).toBeNull();
    // look-alike hosts don't count
    expect(aiSourceFrom("", "https://notchatgpt.com/")).toBeNull();
    expect(aiSourceFrom("", "https://claude.ai.evil.example/")).toBeNull();
  });
});

describe("consent region (time zone, no network)", () => {
  it("asks first in the EU/EEA/UK/CH and when the zone is unknown", () => {
    for (const tz of ["Europe/Berlin", "Europe/London", "Europe/Zurich", "Atlantic/Reykjavik", "Atlantic/Canary", "Asia/Nicosia", "Indian/Reunion", "UTC", "Etc/GMT+3", "", null]) {
      expect(consentRequiredForTimeZone(tz), String(tz)).toBe(true);
      expect(regionFor(tz)).toBe("ask");
    }
  });

  it("defaults to on elsewhere", () => {
    for (const tz of ["America/New_York", "America/Los_Angeles", "Asia/Tokyo", "Australia/Sydney", "America/Sao_Paulo", "Asia/Shanghai"]) {
      expect(consentRequiredForTimeZone(tz), tz).toBe(false);
      expect(regionFor(tz)).toBe("default");
    }
  });

  it("an explicit choice wins, GPC counts as an opt-out, otherwise the region decides", () => {
    expect(analyticsAllowed("granted", "ask", true)).toBe(true);
    expect(analyticsAllowed("declined", "default", false)).toBe(false);
    expect(analyticsAllowed(null, "default", true)).toBe(false);
    expect(analyticsAllowed(null, "default", false)).toBe(true);
    expect(analyticsAllowed(null, "ask", false)).toBeNull();
  });

  it("reads the choice cookie", () => {
    expect(choiceFrom("a=1; pw_consent=declined; b=2")).toBe("declined");
    expect(choiceFrom("pw_consent=granted")).toBe("granted");
    expect(choiceFrom("pw_consent=maybe")).toBeNull();
    expect(choiceFrom("")).toBeNull();
  });
});
