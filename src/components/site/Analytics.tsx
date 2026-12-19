"use client";
/**
 * Everything analytics, mounted once by the root layout: the FlowGlance loader and consent banner (Consent.tsx),
 * identify for signed-in members, and AI-assistant attribution on landing. FlowGlance is the only analytics tool.
 * The owner's own account is excluded on FlowGlance's side, so identify runs for everyone.
 *
 * identify and ai_source wait until analytics may run on this page (ANALYTICS_ON_EVENT from releaseAnalytics): right
 * after the consent check where no banner is needed, or when the visitor clicks Accept / Turn on — same visit, no
 * reload. Their once-per-session marks are written only once the call has actually gone out.
 */
import { useEffect } from "react";
import { useUser } from "@clerk/nextjs";
import { Consent } from "./Consent";
import { ANALYTICS_ON_EVENT, analyticsOn, captureAiSource, flushAiSource, identify } from "@/lib/track";

const IDENTIFIED_KEY = "pw_fw_identified";

function IdentifyMember() {
  const { isLoaded, isSignedIn, user } = useUser();
  const id = user?.id ?? "";
  const email = (user?.primaryEmailAddress?.emailAddress ?? user?.emailAddresses?.[0]?.emailAddress ?? "").toLowerCase();
  useEffect(() => {
    if (!isLoaded || !isSignedIn || !id || !email) return;
    const run = () => {
      if (!analyticsOn()) return; // not yet (or not at all): ANALYTICS_ON_EVENT calls again
      try {
        // Once per browser session per account (a full page load re-mounts this).
        if (sessionStorage.getItem(IDENTIFIED_KEY) === id) return;
      } catch {
        /* storage blocked: identify anyway, it is idempotent on FlowGlance's side */
      }
      if (!identify(id, email)) return;
      try {
        sessionStorage.setItem(IDENTIFIED_KEY, id);
      } catch {
        /* see above */
      }
    };
    run();
    window.addEventListener(ANALYTICS_ON_EVENT, run);
    return () => window.removeEventListener(ANALYTICS_ON_EVENT, run);
  }, [isLoaded, isSignedIn, id, email]);
  return null;
}

function AiSourceOnLanding() {
  useEffect(() => {
    captureAiSource();
    window.addEventListener(ANALYTICS_ON_EVENT, flushAiSource);
    return () => window.removeEventListener(ANALYTICS_ON_EVENT, flushAiSource);
  }, []);
  return null;
}

export function Analytics() {
  return (
    <>
      <Consent />
      <IdentifyMember />
      <AiSourceOnLanding />
    </>
  );
}
