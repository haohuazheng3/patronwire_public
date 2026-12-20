"use client";
/**
 * Browser side of Web Push. Everything that touches navigator/window lives here so the UI
 * components stay small and the pure helpers (platform.ts, payload.ts, policy.ts) stay testable.
 *
 * Lifecycle the helpers cover:
 *  - subscribePush: reuses a healthy subscription, replaces one made with a rotated VAPID key or about to expire.
 *  - repairSubscription: permission is granted but the browser lost the subscription (storage cleared, app re-added):
 *    subscribe again without a gesture.
 *  - reconcileSubscription: tells the server about this endpoint when it is unknown, disabled (410 earlier) or last
 *    reported more than a day ago.
 *  - turnOffPush / finishTurnOff: "Turn off" is remembered on the device; none of the repairs above runs again until
 *    "Turn on" is tapped.
 *  - forgetDeviceOnSignOut / keepSubscribed: signing out takes this device off the account (server row and the
 *    browser's subscription); signing in again links it without a tap when notifications are still allowed.
 */
import { platformFromUA, isInAppBrowser, type DevicePlatform } from "./platform";
import { bytesToUrlBase64, RESYNC_AFTER_MS, resyncDecision, subscriptionNeedsRenewal, urlBase64ToBytes, type ServerDevice } from "./policy";

export const SW_URL = "/sw.js";
const SYNC_KEY = "pw:push:sync"; // JSON { endpoint, at }
const OFF_KEY = "pw:push:off"; // JSON { at, pending }: "Turn off" was tapped on this device
const SIGNED_OUT_KEY = "pw:push:signedout"; // ms: the server answered 401 to a background sync
/** The service worker cannot read localStorage: this cache existing is the same mark for sw.js (keep the name in step). */
export const OFF_CACHE = "pw-push-off";
/** Fired on window when this device's notifications changed outside the card (the device list's "Remove"). */
export const PUSH_CHANGED = "pw:push:changed";
/** A background sync that got 401 waits this long before trying again (a signed-out browser with permission granted). */
const SIGNED_OUT_BACKOFF_MS = 6 * 3600 * 1000;

export function isStandalone(): boolean {
  if (typeof window === "undefined") return false;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  return window.matchMedia?.("(display-mode: standalone)").matches || window.matchMedia?.("(display-mode: fullscreen)").matches || nav.standalone === true;
}

export function detectPlatform(): DevicePlatform {
  if (typeof navigator === "undefined") return "unknown";
  return platformFromUA(navigator.userAgent, { maxTouchPoints: navigator.maxTouchPoints });
}

export function inAppBrowser(): boolean {
  return typeof navigator !== "undefined" && isInAppBrowser(navigator.userAgent);
}

/** The APIs exist (Safari exposes them only inside an installed Home Screen app). */
export function pushSupported(): boolean {
  return typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

export function permissionState(): NotificationPermission | "unsupported" {
  if (typeof window === "undefined" || !("Notification" in window)) return "unsupported";
  return Notification.permission;
}

/**
 * Asks for permission. Call it synchronously inside the tap handler: iOS only shows the prompt from a user gesture,
 * and an `await` before the call ends the gesture. Old Safari builds take a callback; both shapes resolve here.
 */
export function requestPermission(): Promise<NotificationPermission> {
  return new Promise((resolve) => {
    if (typeof window === "undefined" || !("Notification" in window)) return resolve("denied");
    try {
      const r = Notification.requestPermission((p) => resolve(p));
      if (r && typeof (r as Promise<NotificationPermission>).then === "function") (r as Promise<NotificationPermission>).then(resolve, () => resolve(Notification.permission));
    } catch {
      resolve(Notification.permission);
    }
  });
}

export async function registerSw(): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return null;
  try {
    // A registration with a running worker is used as it is: register() queues behind PwaBoot's update(), which
    // downloads sw.js, and on a slow connection the card sat on "Checking…".
    const sw = navigator.serviceWorker;
    const existing = typeof sw.getRegistration === "function" ? await sw.getRegistration("/").catch(() => undefined) : undefined;
    if (existing?.active) return existing;
    await sw.register(SW_URL, { scope: "/", updateViaCache: "none" });
    return await sw.ready;
  } catch {
    return null;
  }
}

export async function currentSubscription(): Promise<PushSubscription | null> {
  if (!pushSupported()) return null;
  const reg = await registerSw();
  if (!reg) return null;
  try {
    return await reg.pushManager.getSubscription();
  } catch {
    return null;
  }
}

let vapidKeyCache: string | null = null;

/** The server's VAPID public key (GET /api/push/key; cached per page load, an hour on the wire). Never baked into the build. */
export async function fetchVapidKey(): Promise<string | null> {
  if (vapidKeyCache) return vapidKeyCache;
  try {
    const res = await fetch("/api/push/key");
    if (!res.ok) return null;
    const j = (await res.json()) as { publicKey?: string };
    vapidKeyCache = j.publicKey ?? null;
    return vapidKeyCache;
  } catch {
    return null;
  }
}

function needsRenewal(sub: PushSubscription, vapidPublicKey: string): boolean {
  const opts = sub.options as PushSubscriptionOptions | undefined;
  return subscriptionNeedsRenewal({ expirationTime: sub.expirationTime, applicationServerKey: opts?.applicationServerKey ?? null }, vapidPublicKey) !== null;
}

/** Endpoint of the subscription subscribePush just replaced; consumed by the next syncSubscription. */
let replacedEndpoint: string | null = null;

export const SW_UNAVAILABLE = "This browser could not start the notification service. Reload the page and try again.";
export const TURNED_OFF = "Notifications are turned off on this device";

/**
 * Returns a subscription made with the current VAPID key that is not about to expire. Prompts for permission only
 * when it is still "default" (must then run inside a user gesture).
 */
export async function subscribePush(vapidPublicKey: string, opts: { fresh?: boolean } = {}): Promise<PushSubscription> {
  if (turnedOffHere()) throw new Error(TURNED_OFF);
  const reg = await registerSw();
  if (!reg) throw new Error(SW_UNAVAILABLE);
  const existing = await reg.pushManager.getSubscription();
  if (existing) {
    if (!opts.fresh && !needsRenewal(existing, vapidPublicKey)) return existing;
    replacedEndpoint = existing.endpoint; // the server rewrites that row instead of adding a second one
    try {
      await existing.unsubscribe();
    } catch {
      /* the push service may already have dropped it */
    }
  }
  const key = urlBase64ToBytes(vapidPublicKey);
  const applicationServerKey = new Uint8Array(key).buffer as ArrayBuffer;
  return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });
}

/** Permission is granted but there may be no subscription: subscribe silently. Null when nothing to do. */
export async function repairSubscription(vapidPublicKey?: string | null): Promise<PushSubscription | null> {
  if (!pushSupported() || permissionState() !== "granted" || turnedOffHere()) return null;
  const key = vapidPublicKey || (await fetchVapidKey());
  if (!key) return null;
  try {
    return await subscribePush(key);
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ "Turn off" is remembered */

interface OffRecord { at: number; pending: string[] }
let offMemory: OffRecord | null = null;

function readOff(): OffRecord | null {
  try {
    const raw = localStorage.getItem(OFF_KEY);
    if (raw == null) return offMemory;
    try {
      const j = JSON.parse(raw) as { at?: unknown; pending?: unknown };
      return { at: typeof j.at === "number" ? j.at : 0, pending: Array.isArray(j.pending) ? j.pending.filter((x): x is string => typeof x === "string") : [] };
    } catch {
      return { at: 0, pending: [] };
    }
  } catch {
    return offMemory;
  }
}
function writeOff(rec: OffRecord) {
  try { localStorage.setItem(OFF_KEY, JSON.stringify(rec)); offMemory = null; } catch { offMemory = rec; }
}
function mirrorOff(off: boolean) {
  try {
    if (typeof caches === "undefined") return;
    void (off ? caches.open(OFF_CACHE) : caches.delete(OFF_CACHE)).catch(() => undefined);
  } catch { /* not a secure context */ }
}

/** "Turn off" was tapped on this device and "Turn on" has not been tapped since. */
export function turnedOffHere(): boolean {
  return typeof window !== "undefined" && readOff() !== null;
}

/** "Turn on" was tapped: the one thing that lets this device subscribe again. */
export function clearTurnedOff() {
  offMemory = null;
  try { localStorage.removeItem(OFF_KEY); } catch { /* ignore */ }
  mirrorOff(false);
}

let turningOff: Promise<void> = Promise.resolve();

/**
 * Carries "Turn off" through, and finishes one that a closed app or a dropped connection cut short. The server row goes
 * first (no alert goes to this device from that request on), then the browser's own subscription. An endpoint the
 * server did not confirm stays in the record for the next page load. Stops as soon as "Turn on" is tapped.
 */
export function finishTurnOff(): Promise<void> {
  const run = (async () => {
    const sub = await currentSubscription();
    const rec = readOff();
    if (!rec) return;
    const pending = new Set(rec.pending);
    if (sub) pending.add(sub.endpoint);
    if (pending.size !== rec.pending.length) writeOff({ at: rec.at, pending: [...pending] });
    for (const endpoint of [...pending]) {
      if (!turnedOffHere()) return;
      if (await forgetSubscription(endpoint)) pending.delete(endpoint);
    }
    if (!turnedOffHere()) return;
    writeOff({ at: rec.at, pending: [...pending] });
    if (sub) {
      try {
        await sub.unsubscribe();
      } catch {
        /* the server row is removed anyway */
      }
    }
  })().catch(() => undefined);
  turningOff = Promise.all([turningOff, run]).then(() => undefined);
  return run;
}

export function turnOffSettled(): Promise<void> {
  return turningOff;
}

/** "Turn off": remembered first, so nothing subscribes this device again behind the user's back, then carried out. */
export function turnOffPush(): Promise<void> {
  const known = syncRecord()?.endpoint;
  const pending = new Set(readOff()?.pending ?? []);
  if (known) pending.add(known);
  writeOff({ at: Date.now(), pending: [...pending] });
  clearSyncRecord();
  mirrorOff(true);
  return finishTurnOff();
}

export interface DeviceInfo {
  platform: DevicePlatform;
  standalone: boolean;
  userAgent: string;
}

export function deviceInfo(): DeviceInfo {
  return { platform: detectPlatform(), standalone: isStandalone(), userAgent: typeof navigator === "undefined" ? "" : navigator.userAgent.slice(0, 300) };
}

function syncRecord(): { endpoint: string; at: number } | null {
  try {
    const raw = localStorage.getItem(SYNC_KEY);
    if (!raw) return null;
    const j = JSON.parse(raw) as { endpoint?: string; at?: number };
    return j.endpoint && typeof j.at === "number" ? { endpoint: j.endpoint, at: j.at } : null;
  } catch {
    return null;
  }
}
function writeSyncRecord(endpoint: string) {
  try { localStorage.setItem(SYNC_KEY, JSON.stringify({ endpoint, at: Date.now() })); localStorage.removeItem(BLOCKED_KEY); localStorage.removeItem(SIGNED_OUT_KEY); } catch { /* private mode */ }
}
export function clearSyncRecord() {
  try { localStorage.removeItem(SYNC_KEY); } catch { /* ignore */ }
}

/** A background sync got 401 recently: PwaBoot leaves the server alone for a while (no request per page view). */
export function signedOutRecently(now = Date.now()): boolean {
  try {
    const at = Number(localStorage.getItem(SIGNED_OUT_KEY) ?? "0");
    return Number.isFinite(at) && now - at < SIGNED_OUT_BACKOFF_MS;
  } catch {
    return false;
  }
}
function markSignedOut() {
  try { localStorage.setItem(SIGNED_OUT_KEY, String(Date.now())); } catch { /* ignore */ }
}
export function clearSignedOut() {
  try { localStorage.removeItem(SIGNED_OUT_KEY); } catch { /* ignore */ }
}

/**
 * What this device knew at its last check, read without waiting for anything: notifications allowed, not turned off
 * here, and the server stored this device's subscription. The card shows "On" from it at once and lets the full check
 * correct it, instead of "Checking…" for as long as the session, the service worker and two requests take.
 */
export function knownOn(): boolean {
  if (typeof window === "undefined" || !pushSupported()) return false;
  const standalone = isStandalone();
  if ((inAppBrowser() || detectPlatform() === "ios") && !standalone) return false;
  return permissionState() === "granted" && !turnedOffHere() && syncRecord() !== null;
}

/** No request of the card's check may hang: a phone just back from sleep can leave one unanswered for a minute. */
export const NET_LIMIT_MS = 10_000;
function limited(ms: number = NET_LIMIT_MS): { signal: AbortSignal | undefined; done(): void } {
  if (typeof AbortController !== "function") return { signal: undefined, done: () => undefined };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  return { signal: ctrl.signal, done: () => clearTimeout(timer) };
}

export interface SyncResult {
  ok: boolean;
  status: number;
  id?: string;
  /** "owned": the endpoint belongs to another account (409). "off": turned off on this device, nothing was sent. */
  code?: string;
}

/** Stores the subscription for the signed-in user. 401 = sign in first, 409 = another account's device. */
export async function syncSubscription(sub: PushSubscription, extra: { oldEndpoint?: string } = {}): Promise<SyncResult> {
  if (turnedOffHere()) return { ok: false, status: 0, code: "off" };
  const json = sub.toJSON();
  const opts = sub.options as PushSubscriptionOptions | undefined;
  // The row to rewrite: the endpoint the server last stored for this browser when it is no longer the current one
  // (the service worker took a rotation it could not report: it has no session with the app closed), else the one
  // subscribePush just replaced.
  const stored = syncRecord()?.endpoint;
  const previous = stored && stored !== sub.endpoint ? stored : replacedEndpoint && replacedEndpoint !== sub.endpoint ? replacedEndpoint : undefined;
  const body = {
    endpoint: json.endpoint,
    keys: json.keys,
    ...deviceInfo(),
    expirationTime: typeof sub.expirationTime === "number" ? Math.round(sub.expirationTime) : null,
    appServerKey: bytesToUrlBase64(opts?.applicationServerKey ?? null) ?? undefined,
    oldEndpoint: extra.oldEndpoint ?? previous,
  };
  replacedEndpoint = null;
  let res: Response;
  const limit = limited();
  try {
    res = await fetch("/api/push/subscribe", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: limit.signal });
  } catch {
    return { ok: false, status: 0 };
  } finally {
    limit.done();
  }
  const j = (await res.json().catch(() => ({}))) as { id?: string; code?: string };
  if (res.ok && json.endpoint) writeSyncRecord(json.endpoint);
  if (res.status === 401) markSignedOut();
  return { ok: res.ok, status: res.status, id: j.id, code: j.code };
}

/** The signed-in user's devices as the server knows them (401 → devices null). */
export async function fetchDevices(): Promise<{ status: number; devices: ServerDevice[] | null }> {
  const limit = limited();
  try {
    const res = await fetch("/api/push/subscribe", { cache: "no-store", signal: limit.signal });
    if (!res.ok) return { status: res.status, devices: null };
    const j = (await res.json()) as { devices?: ServerDevice[] };
    return { status: res.status, devices: j.devices ?? [] };
  } catch {
    return { status: 0, devices: null };
  } finally {
    limit.done();
  }
}

export type ReconcileOutcome = "fresh" | "synced" | "needs-signin" | "conflict" | "error";

/**
 * Makes sure the server has this device. With `probe`, asks the server first and re-POSTs when the endpoint is unknown
 * or disabled; without it, only the 24 h gate decides (enough for a background touch on every page load).
 */
export async function reconcileSubscription(sub: PushSubscription, opts: { probe?: boolean; force?: boolean } = {}): Promise<ReconcileOutcome> {
  const rec = syncRecord();
  const lastAt = rec && rec.endpoint === sub.endpoint ? rec.at : null;
  let due: boolean = Boolean(opts.force) || lastAt == null || Date.now() - lastAt > RESYNC_AFTER_MS;
  let gone = false;
  if (opts.probe) {
    const { status, devices } = await fetchDevices();
    if (status === 401) return "needs-signin";
    if (devices) {
      const state = resyncDecision(sub.endpoint, devices, lastAt);
      gone = state === "missing" || state === "disabled";
      due = due || state !== "fresh";
    }
  }
  if (!due) return "fresh";
  const r = await syncSubscription(sub);
  if (r.status === 401) return "needs-signin";
  if (r.status === 409) return "conflict";
  if (r.ok) return "synced";
  // Only the daily touch did not get through (offline, server down): the server stored this endpoint before and has
  // not said otherwise, so the device is still on.
  return lastAt != null && !gone && (r.status === 0 || r.status >= 500) ? "fresh" : "error";
}

/** The endpoint is linked to another account (shared phone): mint a fresh one and store it for the current user. */
export async function resolveConflict(vapidPublicKey?: string | null): Promise<{ sub: PushSubscription; result: SyncResult } | null> {
  const key = vapidPublicKey || (await fetchVapidKey());
  if (!key) return null;
  const sub = await subscribePush(key, { fresh: true });
  // The endpoint the server just refused is the row to drop, whatever this browser stored before it.
  const owned = replacedEndpoint;
  const result = await syncSubscription(sub, owned && owned !== sub.endpoint ? { oldEndpoint: owned } : {});
  return { sub, result };
}

/**
 * Removes this device's row on the server (POST /api/push/unsubscribe). True when the server gave a final answer;
 * false when the request never arrived, so the caller tries again later. `keepalive`: it outlives the page.
 */
export async function forgetSubscription(endpoint: string): Promise<boolean> {
  try {
    const res = await fetch("/api/push/unsubscribe", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ endpoint }), keepalive: true });
    return res.ok || (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429);
  } catch {
    return false;
  }
}

/** Signing out waits this long for the device to be taken off the account, then goes ahead regardless. */
export const SIGN_OUT_PUSH_LIMIT_MS = 2_500;

/**
 * Signing out: this device stops getting the account's alerts. Without this the server row outlives the session and
 * the next person at this browser keeps receiving the previous member's notifications.
 *
 * Call it before the session ends (the dashboard's "Sign out") so the request still says whose device it is; called
 * after (AuthNav sees the session go: another tab signed out), the endpoint alone is the proof. The server row goes
 * first and its request is started before anything is awaited, so it leaves even if the page is on its way out
 * (keepalive); then the browser's own subscription is dropped, which kills the endpoint at the push service should
 * the request not have arrived (the first push to it then switches the row off). The device is marked signed out so
 * PwaBoot does not subscribe it again for nobody. Safe to call twice: the second call finds nothing to forget.
 * Never throws, and resolves within SIGN_OUT_PUSH_LIMIT_MS: a failure here must not keep anyone signed in.
 */
export function forgetDeviceOnSignOut(): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  const known = syncRecord()?.endpoint ?? null;
  clearSyncRecord();
  markSignedOut();
  const sent = known ? forgetSubscription(known) : Promise.resolve(true);
  const rest = (async () => {
    const sub = await currentSubscription();
    if (!sub) return;
    if (sub.endpoint !== known) await forgetSubscription(sub.endpoint);
    await sub.unsubscribe();
  })();
  const work = Promise.all([sent, rest]).then(() => undefined, () => undefined);
  return Promise.race([work, new Promise<void>((resolve) => window.setTimeout(resolve, SIGN_OUT_PUSH_LIMIT_MS))]);
}

/**
 * Notifications are allowed and not turned off on this device: make sure the browser holds a subscription and the
 * server has it for whoever is signed in. PwaBoot does the same on every page load; this is for the moment a member
 * signs in (or a sign-out did not go through) on a page that is already open.
 */
export async function keepSubscribed(): Promise<void> {
  if (!pushSupported() || permissionState() !== "granted" || turnedOffHere()) return;
  const key = await fetchVapidKey();
  if (!key) return;
  const sub = await repairSubscription(key);
  if (sub) await reconcileSubscription(sub).catch(() => undefined);
}

const BLOCKED_KEY = "pw:push:blocked";

/**
 * Notifications are blocked for this site (browser or system settings). The push service goes on accepting pushes for
 * the old subscription and shows nothing, so the server row would keep the member's email paused while nothing reaches
 * them: remove the row, and alerts go by email. Once per endpoint.
 */
export async function forgetBlockedDevice(): Promise<void> {
  if (permissionState() !== "denied") return;
  const known = syncRecord()?.endpoint ?? null;
  const sub = await currentSubscription();
  let done: string | null = null;
  try { done = localStorage.getItem(BLOCKED_KEY); } catch { /* private mode */ }
  for (const endpoint of new Set([known, sub?.endpoint ?? null])) {
    if (!endpoint || endpoint === done) continue;
    if (!(await forgetSubscription(endpoint))) continue;
    try { localStorage.setItem(BLOCKED_KEY, endpoint); } catch { /* asked again next time, harmless */ }
    if (endpoint === known) clearSyncRecord();
  }
}

/** Android/desktop Chrome hands us the install prompt; PwaBoot parks it here. */
export interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}
declare global {
  interface Window {
    __pwInstallPrompt?: InstallPromptEvent | null;
  }
}
export function installPrompt(): InstallPromptEvent | null {
  return typeof window === "undefined" ? null : (window.__pwInstallPrompt ?? null);
}
export const INSTALL_PROMPT_EVENT = "pw:installprompt";
export const INSTALLED_EVENT = "pw:installed";
