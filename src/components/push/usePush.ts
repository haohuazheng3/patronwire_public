"use client";
/**
 * One state machine for "can this device get notifications, and are they on?", shared by the dashboard's Settings,
 * onboarding and the /install guide. Ported from a sibling product.
 *
 * Self-healing on every evaluate (page load, tab becomes visible, app comes to the foreground):
 *  - permission granted but no subscription → subscribe again silently (storage cleared, app re-added)
 *  - subscription made with a rotated VAPID key or about to expire → replaced
 *  - server does not know this endpoint, or disabled it after a 410 → re-posted
 * None of it runs on a device where "Turn off" was tapped: off stays off until "Turn on" is tapped.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "@clerk/nextjs";
import {
  INSTALLED_EVENT, INSTALL_PROMPT_EVENT, PUSH_CHANGED, SW_UNAVAILABLE, clearSignedOut, clearTurnedOff, currentSubscription, detectPlatform,
  fetchVapidKey, finishTurnOff, forgetBlockedDevice, inAppBrowser, installPrompt, isStandalone, knownOn, permissionState, pushSupported,
  reconcileSubscription, repairSubscription, requestPermission, resolveConflict, subscribePush, syncSubscription, turnOffPush,
  turnOffSettled, turnedOffHere,
} from "@/lib/push/client";
import type { DevicePlatform } from "@/lib/push/platform";
import { track } from "@/lib/track";

export type PushStatus =
  | "checking"
  | "in-app-browser" // Instagram / TikTok web view: nothing works until opened in the real browser
  | "needs-install" // iPhone / iPad in Safari: must be on the Home Screen first
  | "unsupported" // old browser
  | "needs-signin" // subscribed in the browser but no account to link it to
  | "denied" // blocked at the OS / browser level
  | "ready" // one tap away
  | "on"; // subscribed and stored for this account

export interface PushState {
  status: PushStatus;
  platform: DevicePlatform;
  standalone: boolean;
  signedIn: boolean | null;
  /** "Turn off" was tapped on this device (and not "Turn on" since). */
  offHere: boolean;
  busy: boolean;
  error: string | null;
  notice: string | null;
  canInstall: boolean;
  turnOn(): Promise<boolean>;
  turnOff(): Promise<void>;
  sendTest(): Promise<void>;
  install(): Promise<void>;
}

interface TestResponse {
  sent?: number;
  failed?: number;
  disabled?: number;
  sentAt?: string;
  devices?: { device: string; ok: boolean; disabled?: boolean; error?: string | null }[];
  error?: string;
  detail?: string;
}

/** Seconds the server waits before an iPhone test: enough to swipe home or lock the phone. */
export const IOS_TEST_DELAY_SEC = 5;

function describeTest(j: TestResponse): string {
  const ok = (j.devices ?? []).filter((x) => x.ok).map((x) => x.device);
  const bad = (j.devices ?? []).filter((x) => !x.ok);
  const when = j.sentAt ? new Date(j.sentAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "just now";
  if (!j.sent) {
    if (bad.some((x) => x.disabled)) return "That device no longer accepts notifications. Turn them on again on it.";
    return `The test did not go out${bad[0]?.error ? ` (${bad[0].error})` : ""}.`;
  }
  const where = ok.length === 1 ? `to ${ok[0]}` : `to ${ok.length} devices (${ok.join(", ")})`;
  const failed = bad.length ? ` ${bad.length} other device${bad.length === 1 ? "" : "s"} did not accept it.` : "";
  return `Test sent ${where} at ${when}.${failed}`;
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function usePush(): PushState {
  const { isLoaded, isSignedIn } = useAuth();
  const [status, setStatus] = useState<PushStatus>("checking");
  const [platform, setPlatform] = useState<DevicePlatform>("unknown");
  const [standalone, setStandalone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [canInstall, setCanInstall] = useState(false);
  const [offHere, setOffHere] = useState(false);
  const signedIn = isLoaded ? Boolean(isSignedIn) : null;
  /** Bumped by every evaluate() and every tap: an older check still on the network must not overwrite a tap. */
  const run = useRef(0);

  const evaluate = useCallback(async () => {
    const mine = ++run.current;
    const stale = () => mine !== run.current;
    await Promise.resolve();
    if (stale()) return;
    // What this device knew at its last check: open on "On" and let the check below correct it.
    if (knownOn() && !(isLoaded && !isSignedIn)) setStatus((s) => (s === "checking" ? "on" : s));
    let sub = await currentSubscription();
    if (stale()) return;
    const off = turnedOffHere();
    setOffHere(off);
    const p = detectPlatform();
    const sa = isStandalone();
    setPlatform(p);
    setStandalone(sa);
    setCanInstall(Boolean(installPrompt()));
    if (inAppBrowser() && !sa) return setStatus("in-app-browser");
    if (p === "ios" && !sa) return setStatus("needs-install");
    if (!pushSupported()) return setStatus("unsupported");
    if (permissionState() === "denied") {
      void forgetBlockedDevice();
      return setStatus("denied");
    }
    if (off) {
      void finishTurnOff();
      return setStatus("ready");
    }
    if (!isLoaded) return;
    if (isSignedIn) clearSignedOut();
    if (isSignedIn && permissionState() === "granted") {
      const repaired = await repairSubscription(await fetchVapidKey());
      if (stale()) return;
      if (repaired) sub = repaired;
    }
    if (!sub) return setStatus("ready");
    if (!isSignedIn) return setStatus("needs-signin");
    let outcome = await reconcileSubscription(sub, { probe: true });
    if (outcome === "conflict") {
      const fixed = await resolveConflict(await fetchVapidKey()).catch(() => null);
      outcome = fixed?.result.ok ? "synced" : "error";
    }
    if (stale()) return;
    if (outcome === "needs-signin") return setStatus("needs-signin");
    if (outcome === "error") {
      setError("This device's notifications could not be saved. Check your connection and try again.");
      return setStatus("ready");
    }
    setStatus("on");
  }, [isLoaded, isSignedIn]);

  useEffect(() => {
    const t = window.setTimeout(() => void evaluate(), 0);
    return () => window.clearTimeout(t);
  }, [evaluate]);
  useEffect(() => {
    const onPrompt = () => setCanInstall(true);
    const onInstalled = () => {
      setCanInstall(false);
      void evaluate();
    };
    const vis = () => {
      if (document.visibilityState === "visible") void evaluate();
    };
    const changed = () => void evaluate();
    window.addEventListener(INSTALL_PROMPT_EVENT, onPrompt);
    window.addEventListener(INSTALLED_EVENT, onInstalled);
    document.addEventListener("visibilitychange", vis);
    window.addEventListener(PUSH_CHANGED, changed);
    return () => {
      window.removeEventListener(INSTALL_PROMPT_EVENT, onPrompt);
      window.removeEventListener(INSTALLED_EVENT, onInstalled);
      document.removeEventListener("visibilitychange", vis);
      window.removeEventListener(PUSH_CHANGED, changed);
    };
  }, [evaluate]);

  const turnOn = useCallback(async (): Promise<boolean> => {
    run.current++;
    clearTurnedOff();
    setOffHere(false);
    setBusy(true);
    setError(null);
    setNotice(null);
    // The permission prompt must be requested inside the tap (iOS drops it after the first await).
    const permission = pushSupported() ? requestPermission() : Promise.resolve<NotificationPermission>("denied");
    try {
      const key = await fetchVapidKey();
      if (!key) throw new Error("Notifications are not available right now. Please try again later.");
      const perm = await permission;
      if (perm === "denied") {
        setStatus("denied");
        return false;
      }
      if (perm !== "granted") throw new Error("Tap Allow when your browser asks, to get notifications.");
      await Promise.race([turnOffSettled(), new Promise<void>((r) => window.setTimeout(r, 4_000))]);
      let sub = await subscribePush(key);
      let r = await syncSubscription(sub);
      if (r.status === 409) {
        const fixed = await resolveConflict(key);
        if (fixed) {
          sub = fixed.sub;
          r = fixed.result;
        }
      }
      if (r.status === 401) {
        setStatus("needs-signin");
        return false;
      }
      if (!r.ok) throw new Error("This device's notifications could not be saved. Try again.");
      setStatus("on");
      setNotice("Notifications are on for this device.");
      window.dispatchEvent(new Event(PUSH_CHANGED));
      track("push_enabled", { platform: detectPlatform(), standalone: isStandalone() });
      return true;
    } catch (e) {
      const name = (e as { name?: string }).name;
      if (name === "NotAllowedError" || permissionState() === "denied") setStatus("denied");
      else setError(message(e) === SW_UNAVAILABLE ? SW_UNAVAILABLE : message(e));
      return false;
    } finally {
      setBusy(false);
    }
  }, []);

  const turnOff = useCallback(async () => {
    run.current++;
    setOffHere(true);
    setStatus("ready");
    setError(null);
    setNotice(null);
    await turnOffPush();
    window.dispatchEvent(new Event(PUSH_CHANGED));
  }, []);

  const sendTest = useCallback(async () => {
    const ios = detectPlatform() === "ios";
    const delaySec = ios ? IOS_TEST_DELAY_SEC : 0;
    setBusy(true);
    setError(null);
    setNotice(delaySec ? `Sending in ${delaySec} seconds — lock your phone or go to the Home Screen to see the banner.` : null);
    try {
      const res = await fetch("/api/push/test", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ delaySec }) });
      const j = (await res.json().catch(() => ({}))) as TestResponse;
      if (!res.ok) throw new Error(j.detail ?? (res.status === 401 ? "Sign in again to send a test." : "The test could not be sent."));
      setNotice(describeTest(j) + (ios && j.sent ? " iPhone shows no banner while this app is open in front." : ""));
      if (!j.sent) void evaluate();
    } catch (e) {
      // A request cut off while the app sat in the background still reached the server, which sent the test.
      if (delaySec && e instanceof TypeError) setNotice("The test was sent while the app was in the background. Check your lock screen.");
      else setError(message(e));
    } finally {
      setBusy(false);
    }
  }, [evaluate]);

  const install = useCallback(async () => {
    const p = installPrompt();
    if (!p) return;
    setBusy(true);
    try {
      await p.prompt();
      await p.userChoice;
      window.__pwInstallPrompt = null;
      setCanInstall(false);
    } catch {
      /* dismissed */
    } finally {
      setBusy(false);
    }
  }, []);

  return { status, platform, standalone, signedIn, offHere, busy, error, notice, canInstall, turnOn, turnOff, sendTest, install };
}
