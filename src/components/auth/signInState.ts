/**
 * Sign-in sheet addressing and the "code already sent" memory. Pure functions plus a thin localStorage layer.
 *
 * The sheet opens on any page whose URL has ?signin=1 (optionally &next=/path). `next` is only ever a relative path
 * on this site; after signing in the sheet goes there (default /dashboard) and the two parameters are dropped.
 *
 * Resume: on a phone, going to the mail app for the code lets the browser drop the page, above all an in-app
 * browser; back on the site the page loads anew and asking again sends a second code that voids the first. So the
 * address and the step are kept on the device for as long as the code is good, and the next page load opens the
 * sheet on the code field. Clerk keeps the attempt on its side, tied to the browser, so the code already in the
 * inbox still works.
 */

export const DEFAULT_NEXT = "/dashboard";
export const SIGNIN_PARAM = "signin";
export const NEXT_PARAM = "next";

const SELF = "https://patronwire.invalid";

/**
 * A same-origin relative path, or null. Refuses absolute and protocol-relative URLs, backslashes (browsers read
 * "/\evil.com" as "//evil.com"), control characters, and paths that would open the sheet again.
 *
 * The value returned is the URL parser's normalised form, and it is read as an address again by whoever navigates
 * to it. Normalising folds dot segments, so "/.//evil.example" and "/%2e//evil.example" both come out as
 * "//evil.example": harmless as typed, protocol-relative once returned. The same checks therefore run a second time
 * on the result, and the result must still resolve to this origin.
 */
export function safeNext(next: string | null | undefined): string | null {
  if (typeof next !== "string" || !next || next.length > 512) return null;
  if (!next.startsWith("/") || next.startsWith("//") || /[\\\u0000-\u001f\u007f]/.test(next)) return null;
  let u: URL;
  try {
    u = new URL(next, SELF);
  } catch {
    return null;
  }
  if (u.origin !== SELF) return null;
  if (u.pathname.startsWith("//") || u.pathname.includes("\\")) return null;
  u.searchParams.delete(SIGNIN_PARAM);
  u.searchParams.delete(NEXT_PARAM);
  const q = u.searchParams.toString();
  const out = `${u.pathname}${q ? `?${q}` : ""}${u.hash}`;
  if (!out.startsWith("/") || out.startsWith("//") || out.includes("\\")) return null;
  try {
    if (new URL(out, SELF).origin !== SELF) return null;
  } catch {
    return null;
  }
  return out;
}

/** `href` (a full or relative URL) with the sheet opened over it: ?signin=1[&next=…], other parameters kept. */
export function withSignIn(href: string, next?: string | null, base = SELF): string {
  const u = new URL(href, base);
  u.searchParams.delete(NEXT_PARAM);
  u.searchParams.set(SIGNIN_PARAM, "1");
  const n = safeNext(next ?? null);
  if (n) u.searchParams.set(NEXT_PARAM, n);
  return `${pathOf(u)}?${u.searchParams.toString()}${u.hash}`;
}

/** `href` without the sheet's parameters (path + remaining query + hash). */
export function withoutSignIn(href: string, base = SELF): string {
  const u = new URL(href, base);
  u.searchParams.delete(SIGNIN_PARAM);
  u.searchParams.delete(NEXT_PARAM);
  const q = u.searchParams.toString();
  return `${pathOf(u)}${q ? `?${q}` : ""}${u.hash}`;
}

/** The path of a page address, never protocol-relative: history.pushState("//host") throws instead of staying here. */
function pathOf(u: URL): string {
  return u.pathname.replace(/^\/{2,}/, "/");
}

/** A link that opens the sheet on the current page: "?signin=1&next=%2Fpricing%3Fplan%3Dpro". */
export function signInHref(next?: string | null): string {
  const n = safeNext(next ?? null);
  return n ? `?${SIGNIN_PARAM}=1&${NEXT_PARAM}=${encodeURIComponent(n)}` : `?${SIGNIN_PARAM}=1`;
}

/** Open the sheet over the current page without a page load (Next.js syncs useSearchParams with pushState). */
export function openSignIn(next?: string | null): void {
  if (typeof window === "undefined") return;
  window.history.pushState(null, "", withSignIn(window.location.href, next));
}

/* ------------------------------------------------------------------ resume */

const KEY = "pw:signin:pending";
/** Clerk's emailed code is good for 10 minutes; after that there is nothing to pick up. */
export const SIGNIN_RESUME_MS = 10 * 60 * 1000;

export interface PendingSignIn {
  at: number;
  email: string;
  mode: "signin" | "signup";
  /** Where the sheet was going to send them. */
  next?: string;
}

export function parsePendingSignIn(raw: string | null, now: number): PendingSignIn | null {
  if (!raw) return null;
  try {
    const j = JSON.parse(raw) as Partial<PendingSignIn> | null;
    if (!j || typeof j.at !== "number" || typeof j.email !== "string" || !/^[^\s@]+@[^\s@]+$/.test(j.email)) return null;
    if (j.mode !== "signin" && j.mode !== "signup") return null;
    if (now - j.at >= SIGNIN_RESUME_MS || j.at > now + 60_000) return null;
    // The value comes from storage and becomes an address: only a path of this site.
    const next = safeNext(typeof j.next === "string" ? j.next : null) ?? undefined;
    return { at: j.at, email: j.email, mode: j.mode, next };
  } catch {
    return null;
  }
}

/** The sign-in still waiting for its code, or null (none, too old, unreadable). */
export function readPendingSignIn(now = Date.now()): PendingSignIn | null {
  if (typeof window === "undefined") return null;
  try {
    const p = parsePendingSignIn(localStorage.getItem(KEY), now);
    if (!p) localStorage.removeItem(KEY);
    return p;
  } catch {
    return null; // storage blocked: nothing is kept, the sign-in works as it always did
  }
}

export function savePendingSignIn(p: Omit<PendingSignIn, "at">, now = Date.now()): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...p, at: now }));
  } catch {
    /* storage blocked */
  }
}

export function clearPendingSignIn(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* storage blocked */
  }
}

/* ------------------------------------------------------------------ input helpers */

export function normalizeEmail(s: string): string {
  return s.trim().toLowerCase();
}

export function looksLikeEmail(s: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s);
}

/**
 * Digits only, at most six: what typing, autofill and pasting "123 456" or "Your code is 123456 (10 minutes)"
 * all become. A pasted text with a run of exactly six digits gives that run.
 */
export function codeDigits(s: string): string {
  const run = s.length > 6 ? s.match(/(?<!\d)\d{6}(?!\d)/) : null;
  if (run) return run[0];
  return s.replace(/\D/g, "").slice(0, 6);
}

/** Seconds between code requests for one address (the resend button counts down). */
export const RESEND_COOLDOWN_S = 30;
