"use client";
/**
 * Runs on every page (rendered once in the root layout, outside the Clerk provider — so it never asks Clerk who is
 * signed in; the server's 401 says so):
 *  - registers /sw.js (so a Home Screen install is ready for push) and checks for a newer worker on each load and
 *    each return to the foreground; asks the worker to post delivery receipts it could not post earlier;
 *  - when notifications are already allowed on this device, keeps the subscription alive without a tap: subscribes
 *    again if the browser lost it or the VAPID key changed, and re-posts it once a day so the server's last_seen_at
 *    stays fresh. Never on a device where "Turn off" was tapped (it only finishes that turn-off), and not for six
 *    hours after the server answered 401 (signed out: lib/push/client.ts signedOutRecently);
 *  - parks Chrome's install prompt on window for the install guide's "Install" button;
 *  - follows `navigate` messages from the worker (a notification tap on a window it cannot navigate itself).
 * Ported from a sibling product.
 */
import { useEffect } from "react";
import {
  INSTALLED_EVENT, INSTALL_PROMPT_EVENT, fetchVapidKey, finishTurnOff, forgetBlockedDevice, permissionState, reconcileSubscription,
  registerSw, repairSubscription, signedOutRecently, turnedOffHere, type InstallPromptEvent,
} from "@/lib/push/client";

const MAINTAIN_EVERY_MS = 30_000;

export function PwaBoot() {
  useEffect(() => {
    let lastRun = 0;
    let disposed = false;
    const maintain = async () => {
      if (Date.now() - lastRun < MAINTAIN_EVERY_MS) return;
      lastRun = Date.now();
      const reg = await registerSw();
      if (!reg || disposed) return;
      reg.update().catch(() => undefined);
      try {
        reg.active?.postMessage({ type: "flush-receipts" });
      } catch {
        /* no active worker yet */
      }
      if (turnedOffHere()) {
        await finishTurnOff();
        return;
      }
      // Blocked in the browser settings: the server stops counting this device, so alerts go by email.
      if (permissionState() === "denied") {
        await forgetBlockedDevice();
        return;
      }
      if (permissionState() !== "granted" || signedOutRecently()) return;
      const key = await fetchVapidKey();
      if (!key || disposed) return;
      const sub = await repairSubscription(key);
      if (!sub || disposed) return;
      await reconcileSubscription(sub).catch(() => undefined);
    };
    const t = window.setTimeout(() => void maintain(), 0);
    const onVisible = () => {
      if (document.visibilityState === "visible") void maintain();
    };
    document.addEventListener("visibilitychange", onVisible);

    const onPrompt = (e: Event) => {
      e.preventDefault();
      window.__pwInstallPrompt = e as InstallPromptEvent;
      window.dispatchEvent(new Event(INSTALL_PROMPT_EVENT));
    };
    const onInstalled = () => {
      window.__pwInstallPrompt = null;
      window.dispatchEvent(new Event(INSTALLED_EVENT));
    };
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);

    const onMessage = (e: MessageEvent) => {
      const data = e.data as { type?: string; url?: string } | null;
      if (data?.type === "navigate" && typeof data.url === "string") {
        try {
          const target = new URL(data.url, window.location.origin);
          if (target.origin === window.location.origin) window.location.assign(target.href);
        } catch {
          /* malformed */
        }
      }
    };
    if ("serviceWorker" in navigator) navigator.serviceWorker.addEventListener("message", onMessage);

    return () => {
      disposed = true;
      window.clearTimeout(t);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
      if ("serviceWorker" in navigator) navigator.serviceWorker.removeEventListener("message", onMessage);
    };
  }, []);
  return null;
}
