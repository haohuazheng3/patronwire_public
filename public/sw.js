/* PatronWire service worker: Web Push only. No offline cache: every page is live data, and a cached dashboard
   would show yesterday's matches as if they were today's. Ported from a sibling product (same receipts, same
   declarative-push companion handling, tidy-up included from the first version). */
/* global self */

var SW_VERSION = "2026-12-20.1";

self.addEventListener("install", function () { self.skipWaiting(); });
self.addEventListener("activate", function (event) { event.waitUntil(self.clients.claim()); });

/* ------------------------------------------------------------------ push → banner */

/* A message in the declarative format ({ web_push: 8030, notification: {...} }, which WebKit 18.4+ shows by itself)
   reaches this handler only on a browser that does not know the format: read it as the same banner. */
function readPush(event) {
  var data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: "PatronWire", body: event.data ? event.data.text() : "" };
  }
  if (data && data.web_push === 8030 && data.notification && typeof data.notification === "object") {
    var n = data.notification;
    var d = n.data && typeof n.data === "object" ? n.data : {};
    return { title: n.title, body: n.body, tag: n.tag, url: d.url || n.navigate, kind: d.kind, at: d.at, v: d.v, r: d.r, data: d, silent: n.silent === true };
  }
  return data || {};
}

/* ------------------------------------------------------------------ delivery receipts */

/* Each push carries a signed token; posting it back tells the server this device got the push. The token is written
   to a cache before the post, the post gives up after RECEIPT_TIMEOUT_MS (WebKit gives a push handler about 10 s),
   and whatever the server has not acknowledged is sent again, with the time the push arrived, by the next push, the
   next tap on a banner, or the app when it is opened ("flush-receipts"). */
var RECEIPT_CACHE = "pw-push-receipts";
var RECEIPT_TIMEOUT_MS = 5000;
var RECEIPT_KEEP_MS = 24 * 3600 * 1000; // the server ignores a receipt older than this (lib/push/receipt.ts)
var RECEIPT_FLUSH_MAX = 20;

function receiptCache() {
  try {
    return self.caches.open(RECEIPT_CACHE).catch(function () { return null; });
  } catch {
    return Promise.resolve(null);
  }
}

function receiptKey(token) { return "/__receipt/" + encodeURIComponent(token); }

/* Resolves true when the server answered (any answer below 500: a token it refuses will never be accepted later). */
function postReceipt(body, limitMs) {
  var ctrl = typeof AbortController === "function" ? new AbortController() : null;
  var timer = null;
  var gaveUp = new Promise(function (resolve) {
    timer = setTimeout(function () { if (ctrl) ctrl.abort(); resolve(false); }, limitMs || RECEIPT_TIMEOUT_MS);
  });
  var sent = fetch("/api/push/receipt", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    keepalive: true, credentials: "omit", signal: ctrl ? ctrl.signal : undefined,
  }).then(function (res) { return !!res && res.status < 500; }, function () { return false; });
  return Promise.race([sent, gaveUp]).then(function (ok) { if (timer) clearTimeout(timer); return ok; });
}

function sendReceipt(token) {
  var at = Date.now();
  return receiptCache().then(function (cache) {
    var kept = cache ? cache.put(receiptKey(token), new Response(JSON.stringify({ r: token, at: at }))).catch(function () {}) : Promise.resolve();
    return kept.then(function () { return postReceipt({ r: token, at: at, sv: SW_VERSION }); }).then(function (ok) {
      return ok && cache ? cache.delete(receiptKey(token)).catch(function () {}) : undefined;
    });
  }).catch(function () {});
}

/* Sends the receipts the server has not acknowledged (all but `except`, which is on its way right now). */
function flushReceipts(except) {
  return receiptCache().then(function (cache) {
    if (!cache) return undefined;
    return cache.keys().then(function (keys) {
      return Promise.all(keys.slice(0, RECEIPT_FLUSH_MAX).map(function (req) {
        return cache.match(req).then(function (res) { return res ? res.json() : null; }).then(function (j) {
          if (!j || typeof j.r !== "string" || !(Date.now() - j.at < RECEIPT_KEEP_MS)) return cache.delete(req);
          if (j.r === except) return undefined;
          return postReceipt({ r: j.r, at: j.at, late: true, sv: SW_VERSION }).then(function (ok) { return ok ? cache.delete(req) : undefined; });
        }).catch(function () { return undefined; });
      }));
    });
  }).catch(function () {});
}

/* ------------------------------------------------------------------ the companion of a banner iOS showed by itself */

/* A declarative push (lib/push/payload.ts) is shown by iOS without this worker, so it brings no receipt; a quiet
   classic companion follows it for that. iOS does not merge the two by tag, so the companion would stay in the list
   as a second, identical entry: with the banner on screen the companion takes itself off again. What it saw goes to
   the server ("push companion report"): the banners that were there before it and after it, which is the only
   measurement of whether declarative banners really appear on members' phones. Every step has a time limit: the
   whole of it stays well inside the 10 s WebKit gives a push handler. */
var COMPANION_LOOK_MS = 800; // one look at the list may not hold the worker longer than this
var COMPANION_WAIT_MS = 1500; // one more look, when the banner was not there yet
var COMPANION_POST_MS = 3000;

/* One look at the phone's notification list (one tag, or with {} all of it), never longer than COMPANION_LOOK_MS.
   null = cannot tell. */
function lookAtList(filter) {
  var reg = self.registration;
  if (!reg || typeof reg.getNotifications !== "function") return Promise.resolve(null);
  var asked;
  try {
    asked = Promise.resolve(reg.getNotifications(filter));
  } catch {
    return Promise.resolve(null);
  }
  var timer = null;
  var gaveUp = new Promise(function (resolve) { timer = setTimeout(function () { resolve(null); }, COMPANION_LOOK_MS); });
  var found = asked.then(function (list) { return list || []; }, function () { return null; });
  return Promise.race([found, gaveUp]).then(function (v) { if (timer) clearTimeout(timer); return v; });
}

function isCompanion(n) { return !!(n && n.data && n.data.companion === true); }

/* What is on screen under this tag: the banners iOS showed by itself, and our own companions. null = cannot tell. */
function underTag(tag) {
  return lookAtList({ tag: tag }).then(function (all) {
    if (!all) return null;
    var mine = all.filter(isCompanion);
    return { banners: all.length - mine.length, mine: mine };
  });
}

/* Companions an earlier push left behind. iOS sometimes stops
   this worker between showing a companion and taking it off again: the token is in the cache, nothing was posted,
   and the alert sits in the list twice. The next time the worker runs it tidies up:
    - after a later companion (`everything` false): every companion whose banner is on screen under the same tag
      goes, except under `exceptTag`, which settleCompanion has just dealt with;
    - when the app is opened (`everything` true): every companion goes. They are helpers, and the member is
      looking at the app now; the banners iOS showed stay.
   Resolves with how many it closed (0 when the list cannot be read). */
function sweepCompanions(everything, exceptTag) {
  return lookAtList({}).then(function (all) {
    if (!all) return 0;
    var banner = {};
    all.forEach(function (n) { if (n && n.tag && !isCompanion(n)) banner[n.tag] = true; });
    var closed = 0;
    all.forEach(function (n) {
      if (!isCompanion(n)) return;
      if (exceptTag && n.tag === exceptTag) return;
      if (!everything && !(n.tag && banner[n.tag])) return;
      try { n.close(); closed++; } catch { /* it stays */ }
    });
    return closed;
  }).catch(function () { return 0; });
}

/* After the companion is shown. `before` is the look taken first: a banner that was there then and is gone now was
   replaced by the companion (a browser that merges by tag), and nothing is left to tidy. */
function settleCompanion(tag, before) {
  var finish = function (now) {
    var closed = 0;
    if (now && now.banners > 0) now.mine.forEach(function (n) { try { n.close(); closed++; } catch { /* it stays */ } });
    return { b0: before ? before.banners : null, b1: now ? now.banners : null, m: now ? now.mine.length : null, x: closed };
  };
  return underTag(tag).then(function (now) {
    if (!now || now.banners > 0 || (before && before.banners > 0)) return finish(now);
    return new Promise(function (resolve) { setTimeout(resolve, COMPANION_WAIT_MS); })
      .then(function () { return underTag(tag); })
      .then(function (again) { return finish(again || now); });
  });
}

function reportCompanion(token, seen) {
  if (!seen || (seen.b0 === null && seen.b1 === null)) return Promise.resolve();
  return postReceipt({ r: token, seen: seen, sv: SW_VERSION }, COMPANION_POST_MS);
}

self.addEventListener("push", function (event) {
  var data = readPush(event);
  var kind = data.kind || "match";
  var extra = data.data || {};
  var url = typeof data.url === "string" && data.url.charAt(0) === "/" ? data.url : "/dashboard";
  var evidenceUrl = typeof extra.evidenceUrl === "string" && /^https:\/\//.test(extra.evidenceUrl) ? extra.evidenceUrl : null;
  var actions = [];
  if (kind === "match") {
    actions.push({ action: "open", title: "Open" });
    if (evidenceUrl) actions.push({ action: "evidence", title: "See evidence" });
  }
  var options = {
    body: data.body || "",
    icon: "/icons/icon-192.png",
    badge: "/icons/badge-96.png",
    tag: data.tag || undefined,
    renotify: Boolean(data.tag),
    timestamp: data.at ? Date.parse(data.at) || Date.now() : Date.now(),
    data: { url: url, evidenceUrl: evidenceUrl, kind: kind, v: data.v || 1 },
    vibrate: [80, 40, 80],
    actions: actions,
  };
  // The quiet companion of a banner iOS has already shown by itself (lib/push/server.ts, declarative pushes): same
  // tag, no second sound, and marked so that it can find itself in the list. `silent` may not be combined with `vibrate`.
  if (data.silent === true) {
    options.silent = true;
    options.renotify = false;
    delete options.vibrate;
    options.navigate = new URL(url, self.location.origin).href; // a tap opens the page, as it does on the banner it accompanies
    options.data.companion = true;
  }
  var title = data.title || "PatronWire";
  var hasToken = typeof data.r === "string";
  // Safari revokes the subscription after silent pushes, so a notification is always shown.
  var shown;
  var report = Promise.resolve();
  if (data.silent === true && data.tag) {
    // A companion looks for its banner first (a look has a time limit, so it is always shown), then tidies up.
    var before = underTag(data.tag);
    shown = before.then(function () { return self.registration.showNotification(title, options); });
    report = Promise.all([before, shown])
      .then(function (v) { return settleCompanion(data.tag, v[0]); })
      // Then the companions earlier pushes left behind; `s` in the report says how many there were.
      .then(function (seen) { return sweepCompanions(false, data.tag).then(function (s) { seen.s = s; return seen; }); })
      .then(function (seen) { return hasToken ? reportCompanion(data.r, seen) : undefined; })
      .catch(function () { return undefined; });
  } else {
    shown = self.registration.showNotification(title, options);
  }
  // Delivery receipt: never delays or blocks the banner, gives up after RECEIPT_TIMEOUT_MS, and a failure is kept
  // for later instead of being lost. Older receipts that never got through ride along.
  var receipt = hasToken ? sendReceipt(data.r) : Promise.resolve();
  var older = flushReceipts(hasToken ? data.r : undefined);
  event.waitUntil(Promise.all([shown, receipt, older, report]));
});

/* ------------------------------------------------------------------ tap → the right page */

function sameDocument(clientUrl, targetHref) {
  try {
    var a = new URL(clientUrl);
    var b = new URL(targetHref);
    return a.origin === b.origin && a.pathname === b.pathname && a.search === b.search;
  } catch {
    return false;
  }
}

function openOrFocus(targetHref) {
  return self.clients
    .matchAll({ type: "window", includeUncontrolled: true })
    .then(function (list) {
      // 1. A window already showing the page: just bring it forward.
      for (var i = 0; i < list.length; i++) {
        if (sameDocument(list[i].url, targetHref) && "focus" in list[i]) return list[i].focus();
      }
      // 2. Any window of ours: focus it, then navigate it (or ask the page to, where navigate() is missing).
      for (var j = 0; j < list.length; j++) {
        var c = list[j];
        if (!("focus" in c)) continue;
        if ("navigate" in c) {
          return c.focus().then(function (fc) { return (fc || c).navigate(targetHref); }).then(function (nc) { return nc || c; });
        }
        return c.focus().then(function (fc) {
          (fc || c).postMessage({ type: "navigate", url: targetHref });
          return fc || c;
        });
      }
      // 3. Nothing open (app killed, phone locked): open a new window.
      return self.clients.openWindow(targetHref);
    })
    .catch(function () {
      return self.clients.openWindow(targetHref);
    });
}

self.addEventListener("notificationclick", function (event) {
  event.notification.close();
  var d = event.notification.data || {};
  // A tap means the device is awake and online: the receipts that never got through go now.
  var late = flushReceipts();
  if (event.action === "evidence" && d.evidenceUrl) {
    event.waitUntil(Promise.all([self.clients.openWindow(d.evidenceUrl), late]));
    return;
  }
  var target = new URL(d.url || "/dashboard", self.location.origin).href;
  event.waitUntil(Promise.all([openOrFocus(target), late]));
});

/* ------------------------------------------------------------------ rotation → tell the server */

function vapidKey(oldSubscription) {
  var key = oldSubscription && oldSubscription.options && oldSubscription.options.applicationServerKey;
  if (key) return Promise.resolve(key);
  return fetch("/api/push/key")
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (j) { return j && j.publicKey ? urlBase64ToBytes(j.publicKey) : null; })
    .catch(function () { return null; });
}

function urlBase64ToBytes(s) {
  var padded = (s + "=".repeat((4 - (s.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  var bin = atob(padded);
  var out = new Uint8Array(bin.length);
  for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToUrlBase64(buf) {
  if (!buf) return undefined;
  var u8 = buf instanceof ArrayBuffer ? new Uint8Array(buf) : new Uint8Array(buf.buffer || buf);
  var bin = "";
  for (var i = 0; i < u8.length; i++) bin += String.fromCharCode(u8[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/* The worker cannot tell an iPhone from an iPad from a Mac, so it says "unknown": the server keeps the platform,
   standalone flag and user agent the old row had (src/app/api/push/subscribe/route.ts).
   The server stores a subscription only for a signed-in member, and this worker usually runs with the app closed,
   when the session cookie has run out: the answer is then 401. That is expected and stays quiet. The page posts the
   new endpoint the next time the member opens the app (src/lib/push/client.ts); until then the old endpoint's row is
   taken off the server, so alerts go by email instead of to an endpoint that no longer shows anything. */
function reportSubscription(sub, oldEndpoint) {
  var json = sub.toJSON();
  var key = sub.options && sub.options.applicationServerKey;
  return fetch("/api/push/subscribe", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      endpoint: json.endpoint,
      keys: json.keys,
      oldEndpoint: oldEndpoint || undefined,
      expirationTime: typeof sub.expirationTime === "number" ? Math.round(sub.expirationTime) : null,
      appServerKey: bytesToUrlBase64(key),
      platform: "unknown",
      standalone: true,
    }),
  }).then(function (res) {
    return res && res.status === 401 && oldEndpoint && oldEndpoint !== json.endpoint ? forgetEndpoint(oldEndpoint) : undefined;
  });
}

/* Takes a dead endpoint's row off the server (POST /api/push/unsubscribe: it needs no session, the endpoint is the
   proof). Whatever the answer (rate-limited, offline), nothing is shown or retried: a row that stays is switched off
   by the first push that fails on it. */
function forgetEndpoint(endpoint) {
  return fetch("/api/push/unsubscribe", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ endpoint: endpoint }), keepalive: true,
  }).then(function () { return undefined; }, function () { return undefined; });
}

/* "Turn off" was tapped in the app. localStorage cannot be read here, so the page keeps a cache of this name as the
   mark (src/lib/push/client.ts OFF_CACHE). Unreadable → not off, as before. */
var OFF_CACHE = "pw-push-off";

function turnedOff() {
  try {
    return self.caches.has(OFF_CACHE).catch(function () { return false; });
  } catch {
    return Promise.resolve(false);
  }
}

/* The push service rotated or expired the subscription. The browser may hand us the replacement
   (newSubscription); otherwise subscribe again with the same key (or the server's current one) and
   report it with the old endpoint, which is how the server knows which row to rewrite (reportSubscription
   says what happens without a session).
   Not on a device that was turned off: a rotation must not turn it back on, so a replacement is dropped. */
self.addEventListener("pushsubscriptionchange", function (event) {
  var old = event.oldSubscription;
  var oldEndpoint = old ? old.endpoint : null;
  event.waitUntil(
    turnedOff()
      .then(function (off) {
        if (off) return event.newSubscription ? event.newSubscription.unsubscribe() : null;
        var fresh = event.newSubscription
          ? Promise.resolve(event.newSubscription)
          : vapidKey(old).then(function (key) {
              if (!key) return null;
              return self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
            });
        return fresh.then(null, function () { return null; }).then(function (sub) {
          if (sub) return reportSubscription(sub, oldEndpoint);
          // No replacement could be made (no key, permission gone): the old endpoint is dead all the same.
          return oldEndpoint ? forgetEndpoint(oldEndpoint) : null;
        });
      })
      .catch(function () { return undefined; }),
  );
});

self.addEventListener("message", function (event) {
  if (event.data && event.data.type === "version" && event.source) event.source.postMessage({ type: "version", version: SW_VERSION });
  // The app was opened (PwaBoot): send the receipts the server never got, and take leftover companions off the screen.
  if (event.data && event.data.type === "flush-receipts") {
    var flushed = Promise.all([flushReceipts(), sweepCompanions(true)]);
    if (typeof event.waitUntil === "function") event.waitUntil(flushed);
  }
});
