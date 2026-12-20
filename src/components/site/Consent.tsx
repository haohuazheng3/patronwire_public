"use client";
/**
 * FlowGlance — the only analytics — and when it may run. The visitor's time zone places them (lib/consent.ts): in the
 * EU, the EEA, the UK and Switzerland (or anywhere we can't place) a banner asks first and FlowGlance loads only after
 * "Accept"; everywhere else it loads straight away and the footer's "Do not track me" turns it off. The choice lives
 * in a first-party cookie for 180 days; a Global Privacy Control signal counts as an opt-out.
 *
 * The snippet only ever loads on the production host over https: local runs, preview deployments and Lighthouse
 * builds would otherwise count as visitors. The site key is NEXT_PUBLIC_FLOWGLANCE_KEY, inlined at
 * build time. identify() happens in Analytics.tsx for signed-in members; it and the landing's ai_source wait for
 * releaseAnalytics() (lib/track.ts fires ANALYTICS_ON_EVENT), so a visitor who accepts later in the visit gets both
 * without a reload.
 */
import { useEffect, useState } from "react";
import { PendingLink } from "@/components/ui/PendingLink";
import { CHOICE_DAYS, CONSENT_COOKIE, analyticsAllowed, choiceFrom, regionFor, type Choice } from "@/lib/consent";
import { holdAnalytics, releaseAnalytics } from "@/lib/track";

const SITE_HOST = new URL(process.env.NEXT_PUBLIC_SITE_URL ?? "https://patronwire.com").hostname;
const SNIPPET_ID = "fw-snippet";
export const CONSENT_EVENT = "pw:consent";

function writeCookie(name: string, value: string) {
  const secure = location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${name}=${value}; Path=/; Max-Age=${CHOICE_DAYS * 86400}; SameSite=Lax${secure}`;
}

function loadFlowGlance() {
  // Trimmed: a value pasted into the hosting dashboard with a trailing newline sent "%0A" with every event (404).
  const key = process.env.NEXT_PUBLIC_FLOWGLANCE_KEY?.trim();
  if (!key || location.protocol !== "https:" || location.hostname !== SITE_HOST || document.getElementById(SNIPPET_ID)) return;
  const s = document.createElement("script");
  s.id = SNIPPET_ID;
  s.src = "https://flowglance.com/fw.js";
  s.async = true;
  s.dataset.site = key;
  document.head.appendChild(s);
}

function apply(allowed: boolean) {
  if (allowed) {
    releaseAnalytics();
    loadFlowGlance();
  } else holdAnalytics();
}

/** Accept / Decline on the banner, and "Do not track me" / "Turn on" in the footer. */
export function setAnalyticsChoice(choice: Choice) {
  writeCookie(CONSENT_COOKIE, choice);
  window.dispatchEvent(new CustomEvent<Choice>(CONSENT_EVENT, { detail: choice }));
  if (choice === "granted") return apply(true);
  apply(false);
  // A running snippet can't be unloaded: reload once so the rest of the visit happens without it.
  if (document.getElementById(SNIPPET_ID)) window.location.reload();
}

export function currentChoice(): Choice | null {
  return choiceFrom(document.cookie);
}

function hasGpc(): boolean {
  return (navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl === true;
}

function timeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone ?? "";
  } catch {
    return "";
  }
}

export function Consent() {
  const [asking, setAsking] = useState(false);

  useEffect(() => {
    // After first paint: nothing here should compete with the page. Until it runs, track() calls wait in the queue
    // (and are dropped if we end up having to ask).
    const t = window.setTimeout(() => {
      const allowed = analyticsAllowed(choiceFrom(document.cookie), regionFor(timeZone()), hasGpc());
      apply(allowed === true);
      if (allowed === null) setAsking(true);
    }, 0);
    const answered = () => setAsking(false);
    window.addEventListener(CONSENT_EVENT, answered);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener(CONSENT_EVENT, answered);
    };
  }, []);

  if (!asking) return null;
  return (
    <div role="region" aria-label="Analytics consent" className="fixed inset-x-3 z-[60] sm:inset-x-auto sm:right-5 sm:w-[380px]" style={{ bottom: "calc(env(safe-area-inset-bottom) + 12px)" }}>
      <div className="pane fade-in p-5">
        <p className="font-semibold text-ink">May we record how you use this site?</p>
        <p className="mt-1.5 text-sm leading-relaxed text-ink-2">
          FlowGlance, our only analytics tool, records the pages you open, what you click, how far you scroll and what you enter in forms. Nothing loads unless you accept.{" "}
          <PendingLink href="/privacy#analytics" className="underline underline-offset-2 hover:text-ink">
            Details
          </PendingLink>
        </p>
        <div className="mt-4 grid grid-cols-2 gap-2">
          <button type="button" className="btn btn-ink btn-sm" onClick={() => setAnalyticsChoice("granted")}>
            Accept
          </button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAnalyticsChoice("declined")}>
            Decline
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * Footer control: "Do not track me" while analytics may run, "Analytics off · Turn on" after opting out.
 * (Render it in components/site/Footer.tsx.)
 */
export function TrackingChoice() {
  const [choice, setChoice] = useState<Choice | null>(null);
  useEffect(() => {
    const sync = () => setChoice(currentChoice() ?? (hasGpc() ? "declined" : null));
    const t = window.setTimeout(sync, 0);
    window.addEventListener(CONSENT_EVENT, sync);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener(CONSENT_EVENT, sync);
    };
  }, []);
  if (choice === "declined") {
    return (
      <span>
        Analytics off ·{" "}
        <button type="button" className="underline underline-offset-2 hover:text-ink" onClick={() => setAnalyticsChoice("granted")}>
          Turn on
        </button>
      </span>
    );
  }
  return (
    <button type="button" className="text-left hover:text-ink" onClick={() => setAnalyticsChoice("declined")}>
      Do not track me
    </button>
  );
}
