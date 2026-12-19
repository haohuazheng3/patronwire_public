/**
 * Clerk Protect's mid-flow challenge, run by our own sign-in form.
 *
 * Why (PickupChecker, FlowGlance 2026-12-12 13:21 UTC): a visitor from ChatGPT entered the right code twice; both times Clerk answered
 * the sign-up with status "missing_requirements" and missingFields ["protect_check"], and no account was made. Clerk
 * Protect can hold a sign-in or sign-up until the browser runs a challenge. Clerk's own components run it in a modal,
 * but we never load them (Clerk's future API, our own UI), so the attempt stayed stuck and every Verify failed the same
 * way. The two 2026-12-08 sign-ups that "verified but never reached complete" were most likely the same gate.
 *
 * The contract (from @clerk/shared internal/clerk-js/protectCheck, 6.x): load the ES module at `protectCheck.sdkUrl`,
 * call its default export `(container, { token, uiHints, signal, setWidgetVisible }) => Promise<proofToken>`, then hand
 * the proof to `submitProtectCheck({ proofToken })`. The answer may carry another challenge (a chain), so loop.
 * We do not import Clerk's helper: it lives under an internal path of a package we do not depend on directly.
 */

export interface ProtectCheckLike { token: string; sdkUrl: string; uiHints?: Record<string, string> }
export interface ProtectGated {
  readonly protectCheck: ProtectCheckLike | null;
  submitProtectCheck(params: { proofToken: string }): Promise<{ error: unknown }>;
}

/** Thrown when the challenge cannot be run; `code` is what the form logs (clerkCode reads it). */
export class ProtectCheckError extends Error {
  constructor(message: string, readonly code: string) { super(message); this.name = "ProtectCheckError"; }
}

/** The SDK URL must be https and carry no credentials: dynamic import() would also run data:/blob: modules. */
export function safeSdkUrl(url: string): string {
  let u: URL;
  try { u = new URL(url); } catch { throw new ProtectCheckError("Protect check sdk_url is not a valid URL", "protect_check_invalid_sdk_url"); }
  if (u.protocol !== "https:" || u.username || u.password) throw new ProtectCheckError("Protect check sdk_url is not allowed", "protect_check_invalid_sdk_url");
  return u.toString();
}

type ChallengeModule = { default?: unknown };
const defaultLoad = (url: string): Promise<ChallengeModule> => import(/* webpackIgnore: true */ /* turbopackIgnore: true */ url);

/** Longest wait for the module itself to load (the challenge then owns its own time, as in Clerk's helper). */
const LOAD_TIMEOUT_MS = 60_000;
/** Chained challenges are rare; a bound keeps a misbehaving answer from looping forever. */
const MAX_CHALLENGES = 5;

/**
 * Runs every pending Protect challenge on `res` (a sign-in or sign-up). Does nothing when there is none, so it is safe
 * to call after every step. Throws ProtectCheckError (or the error Clerk returns on submit) when it cannot pass.
 */
export async function passProtectChecks(res: ProtectGated, container: HTMLElement | null, opts: {
  load?: (url: string) => Promise<ChallengeModule>;
  setWidgetVisible?: (visible: boolean) => void;
  signal?: AbortSignal;
} = {}): Promise<boolean> {
  const load = opts.load ?? defaultLoad;
  let ran = false;
  for (let i = 0; res.protectCheck; i++) {
    if (i >= MAX_CHALLENGES) throw new ProtectCheckError("Too many chained protect checks", "protect_check_loop");
    const { sdkUrl, token, uiHints } = res.protectCheck;
    const url = safeSdkUrl(sdkUrl);
    let mod: ChallengeModule;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      mod = await Promise.race([
        load(url),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("timeout")), LOAD_TIMEOUT_MS); }),
      ]);
    } catch {
      throw new ProtectCheckError("Protect check script failed to load", "protect_check_script_load_failed");
    } finally { clearTimeout(timer); }
    if (typeof mod.default !== "function") throw new ProtectCheckError("Protect check script has no default export", "protect_check_invalid_script");
    let proofToken: unknown;
    try {
      proofToken = await (mod.default as (c: HTMLElement | null, o: object) => Promise<unknown>)(container, {
        token, uiHints, signal: opts.signal, setWidgetVisible: opts.setWidgetVisible,
      });
    } catch {
      throw new ProtectCheckError("Protect check failed", "protect_check_execution_failed");
    } finally { opts.setWidgetVisible?.(false); }
    if (typeof proofToken !== "string" || !proofToken) throw new ProtectCheckError("Protect check gave no proof", "protect_check_execution_failed");
    const r = await res.submitProtectCheck({ proofToken });
    if (r.error) throw r.error;
    ran = true;
  }
  return ran;
}
