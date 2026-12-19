"use client";
/**
 * Email → 6-digit code, one entry for signing in and signing up (Clerk's future API, our own UI; ported from
 * PickupChecker's EmailSignIn). An address with an account signs in with email_code; any other address signs up
 * with that email and an emailed code. No password, no name, no Google. Clerk sends the code.
 *
 * Bot protection: <div id="clerk-captcha" /> is where Clerk mounts its sign-up CAPTCHA, and Clerk Protect may hold
 * an attempt until the browser runs a challenge — run after every step (lib/protectCheck.ts).
 *
 * A code sent before the page went away is picked up again (signInState.ts): the code field comes back for the same
 * address while Clerk still holds the attempt, so the code already in the inbox works.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth, useSignIn, useSignUp } from "@clerk/nextjs";
import { clerkCode, clerkMessage, isAlreadySignedIn, isAlreadyVerified, isUnknownAddress, needsNewCode } from "@/lib/clerkError";
import { passProtectChecks, type ProtectGated } from "@/lib/protectCheck";
import {
  RESEND_COOLDOWN_S,
  clearPendingSignIn,
  codeDigits,
  looksLikeEmail,
  normalizeEmail,
  readPendingSignIn,
  savePendingSignIn,
} from "./signInState";
import { TRIAL_DAYS } from "./trial";

/**
 * Codes this page asked for, by address: a second one voids the first. Outside the component because the sheet
 * mounts the form again each time it opens. PickupChecker (2026-11-13, 11-27): a member whose mail took a minute
 * asked again five times, each time typing the code the new request had just made worthless.
 */
const SENT = new Map<string, number>();

/** Errors that are part of normal use; anything else is reported so a stuck sign-in shows up in /admin. */
const EXPECTED = new Set([
  "form_code_incorrect",
  "verification_expired",
  "verification_failed",
  "too_many_requests",
  "rate_limit_exceeded",
  "form_param_format_invalid",
  "form_param_nil",
  "verification_already_verified",
]);

class IncompleteError extends Error {
  readonly code = "signin_incomplete";
  constructor(status: string, missing: string) {
    super(`Verification didn't finish (${status}${missing ? `: ${missing}` : ""}). Send a new code and try again.`);
    this.name = "IncompleteError";
  }
}

function report(stage: string, e: unknown, extra: Record<string, unknown> = {}) {
  const code = clerkCode(e) ?? (e instanceof Error ? e.name : "other");
  if (EXPECTED.has(code)) return;
  try {
    void fetch("/api/errors", {
      method: "POST",
      headers: { "content-type": "application/json" },
      keepalive: true,
      body: JSON.stringify({ kind: "signin", message: `signin ${stage}: ${code} ${JSON.stringify(extra)}`.slice(0, 500), url: window.location.pathname }),
    }).catch(() => undefined);
  } catch {
    /* reporting never gets in the way */
  }
}

type Busy = "send" | "resend" | "verify" | null;
type Mode = "signin" | "signup";

export function EmailCodeForm({ next, onSignedIn }: { next: string; onSignedIn: () => void }) {
  const { isLoaded } = useAuth();
  const { signIn } = useSignIn();
  const { signUp } = useSignUp();
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [mode, setMode] = useState<Mode | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<{ text: string; newCode: boolean } | null>(null);
  const [sent, setSent] = useState(0);
  const [cooldownEnd, setCooldownEnd] = useState(0);
  const [now, setNow] = useState(0);
  const emailRef = useRef<HTMLInputElement>(null);
  const codeRef = useRef<HTMLInputElement>(null);
  /** The last code sent to Clerk: autofill / paste submits a full code once, not again after a refusal. */
  const lastTried = useRef("");
  const busyRef = useRef<Busy>(null);

  // Focus the field of the step (after the sheet's own focus handling).
  useEffect(() => {
    const t = window.setTimeout(() => (mode ? codeRef.current : emailRef.current)?.focus(), 60);
    return () => window.clearTimeout(t);
  }, [mode]);

  // Resend countdown.
  useEffect(() => {
    if (!cooldownEnd) return;
    const tick = () => setNow(Date.now());
    const t = window.setInterval(tick, 250);
    const first = window.setTimeout(tick, 0);
    return () => {
      window.clearInterval(t);
      window.clearTimeout(first);
    };
  }, [cooldownEnd]);
  const cooldown = cooldownEnd && now ? Math.max(0, Math.ceil((cooldownEnd - now) / 1000)) : 0;

  // A code was sent and the page went away: back on the code field for the same address, as long as Clerk still
  // holds that attempt; otherwise the address is filled in, one tap from a new code.
  const resumed = useRef(false);
  useEffect(() => {
    if (!isLoaded || !signIn || !signUp || resumed.current) return;
    resumed.current = true;
    const p = readPendingSignIn();
    if (!p) return;
    const alive =
      p.mode === "signin"
        ? signIn.status === "needs_first_factor" && (signIn.identifier ?? "").toLowerCase() === p.email
        : (signUp.emailAddress ?? "").toLowerCase() === p.email && signUp.unverifiedFields.includes("email_address");
    // After this render, never inside the effect: the fields are this component's own state.
    window.setTimeout(() => {
      setEmail(p.email);
      if (alive) {
        setMode(p.mode);
        setSent(Math.max(1, SENT.get(p.email) ?? 0));
      }
    }, 0);
  }, [isLoaded, signIn, signUp]);

  // Clerk Protect may hold an attempt until the browser runs a challenge: run it after each step.
  const protectRef = useRef<HTMLDivElement>(null);
  const [protectVisible, setProtectVisible] = useState(false);
  const gate = useCallback(
    (res: unknown) => passProtectChecks(res as ProtectGated, protectRef.current, { setWidgetVisible: setProtectVisible }),
    [],
  );

  const start = (b: Exclude<Busy, null>) => {
    busyRef.current = b;
    setBusy(b);
    setError(null);
  };
  const stop = () => {
    busyRef.current = null;
    setBusy(null);
  };

  const sendCode = async (kind: "send" | "resend") => {
    if (!signIn || !signUp || busyRef.current) return;
    const addr = normalizeEmail(email);
    if (!looksLikeEmail(addr)) {
      setError({ text: "Enter a valid email address.", newCode: false });
      emailRef.current?.focus();
      return;
    }
    start(kind);
    try {
      const created = await signIn.create({ identifier: addr });
      let m: Mode;
      if (!created.error) {
        await gate(signIn);
        const r = await signIn.emailCode.sendCode();
        if (r.error) throw r.error;
        m = "signin";
      } else if (isUnknownAddress(created.error)) {
        // The consent line sits right above the button that gets here.
        const su = await signUp.create({ emailAddress: addr, legalAccepted: true });
        if (su.error) throw su.error;
        await gate(signUp);
        const r = await signUp.verifications.sendEmailCode();
        if (r.error) throw r.error;
        m = "signup";
      } else if (isAlreadySignedIn(created.error)) {
        onSignedIn();
        return;
      } else {
        throw created.error;
      }
      const n = (SENT.get(addr) ?? 0) + 1;
      SENT.set(addr, n);
      savePendingSignIn({ email: addr, mode: m, next });
      lastTried.current = "";
      setEmail(addr);
      setCode("");
      setMode(m);
      setSent(n);
      setCooldownEnd(Date.now() + RESEND_COOLDOWN_S * 1000);
    } catch (e) {
      report(kind, e);
      setError({ text: clerkMessage(e), newCode: false });
    } finally {
      stop();
    }
  };

  const verify = async (value: string) => {
    if (!signIn || !signUp || !mode || busyRef.current) return;
    const c = codeDigits(value);
    if (c.length !== 6) {
      setError({ text: "Enter the 6-digit code from the email.", newCode: false });
      codeRef.current?.focus();
      return;
    }
    lastTried.current = c;
    start("verify");
    try {
      if (mode === "signin") {
        const r = await signIn.emailCode.verifyCode({ code: c });
        // Already used: the attempt is past the code, so go on to its status rather than repeat the answer.
        if (r.error && !isAlreadyVerified(r.error)) throw r.error;
        await gate(signIn);
        if (signIn.status !== "complete") throw new IncompleteError(String(signIn.status), "");
        const f = await signIn.finalize();
        if (f.error) throw f.error;
      } else {
        const r = await signUp.verifications.verifyEmailCode({ code: c });
        if (r.error && !isAlreadyVerified(r.error)) throw r.error;
        await gate(signUp);
        if (signUp.status !== "complete") throw new IncompleteError(String(signUp.status), signUp.missingFields.join(","));
        const f = await signUp.finalize();
        if (f.error) throw f.error;
      }
      SENT.delete(email);
      clearPendingSignIn();
      onSignedIn();
    } catch (e) {
      // Which error after how many codes, and what Clerk still wanted: a stuck sign-in otherwise looks the same
      // whether the code was wrong, too old, or one request too many.
      report("verify", e, {
        mode,
        sent,
        status: String(mode === "signin" ? signIn.status : signUp.status),
        missing: mode === "signup" ? signUp.missingFields.join(",") : "",
      });
      setError({ text: e instanceof IncompleteError ? e.message : clerkMessage(e), newCode: needsNewCode(e) || e instanceof IncompleteError });
      window.setTimeout(() => codeRef.current?.select(), 0);
    } finally {
      stop();
    }
  };

  const changeEmail = () => {
    clearPendingSignIn();
    setMode(null);
    setCode("");
    setError(null);
    setCooldownEnd(0);
    lastTried.current = "";
  };

  const working = busy !== null;

  return (
    <div>
      <p className="eyebrow">PatronWire</p>
      <h2 id="pw-signin-title" className="h2 mt-2">
        {mode ? "Check your email" : "Sign in or create your account"}
      </h2>
      <p className="mt-3 text-[0.95rem] leading-relaxed text-ink-2">
        {mode ? (
          <>
            We sent a 6-digit code to <span className="font-medium text-ink">{email}</span>.
          </>
        ) : (
          "Enter your email and we'll send you a 6-digit code. No password to remember."
        )}
      </p>

      {!mode ? (
        <form
          className="mt-6"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void sendCode("send");
          }}
        >
          <label htmlFor="pw-signin-email" className="label">
            Email
          </label>
          <input
            ref={emailRef}
            id="pw-signin-email"
            name="email"
            className="input"
            type="email"
            inputMode="email"
            autoComplete="email"
            autoCapitalize="none"
            spellCheck={false}
            placeholder="you@example.com"
            value={email}
            readOnly={working}
            aria-invalid={Boolean(error) || undefined}
            aria-describedby={error ? "pw-signin-error" : undefined}
            onChange={(e) => setEmail(e.target.value)}
          />
          <button
            type="submit"
            className="btn btn-primary btn-lg mt-3 w-full"
            data-pending={busy === "send" || undefined}
            aria-busy={busy === "send"}
            disabled={!isLoaded}
          >
            {busy === "send" ? "Sending code" : isLoaded ? "Email me a code" : "Loading"}
          </button>
        </form>
      ) : (
        <form
          className="mt-6"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void verify(code);
          }}
        >
          <label htmlFor="pw-signin-code" className="label">
            6-digit code
          </label>
          <input
            ref={codeRef}
            id="pw-signin-code"
            name="code"
            className="input input-code"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]*"
            enterKeyHint="go"
            placeholder="••••••"
            value={code}
            readOnly={busy === "verify"}
            aria-invalid={Boolean(error) || undefined}
            aria-describedby={error ? "pw-signin-error" : "pw-signin-code-help"}
            onChange={(e) => {
              const v = codeDigits(e.target.value);
              setCode(v);
              if (error) setError(null);
              // Autofill, paste or the sixth digit: verify at once, but never the same refused code twice.
              if (v.length === 6 && v !== lastTried.current) void verify(v);
            }}
          />
          <button
            type="submit"
            className="btn btn-primary btn-lg mt-3 w-full"
            data-pending={busy === "verify" || undefined}
            aria-busy={busy === "verify"}
          >
            {busy === "verify" ? "Checking code" : "Verify and continue"}
          </button>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-1">
            <button
              type="button"
              className="btn btn-quiet btn-sm -ml-3"
              disabled={cooldown > 0}
              data-pending={busy === "resend" || undefined}
              onClick={() => void sendCode("resend")}
            >
              {busy === "resend" ? "Sending" : cooldown > 0 ? <span>Resend code in <span className="num">{cooldown}</span>s</span> : "Resend code"}
            </button>
            <button type="button" className="btn btn-quiet btn-sm -mr-3" disabled={working} onClick={changeEmail}>
              Use a different email
            </button>
          </div>
          <p id="pw-signin-code-help" className="mt-2 text-xs leading-relaxed text-ink-3">
            {sent > 1 ? (
              <span className="font-medium text-warn">Only the newest code works. The email can take a minute to arrive.</span>
            ) : (
              "The code works for 10 minutes. Not there? Check spam or promotions."
            )}
          </p>
        </form>
      )}

      {error && (
        <div id="pw-signin-error" role="alert" className="mt-3 rounded-[var(--r-md)] bg-[color-mix(in_srgb,var(--bad)_10%,transparent)] px-4 py-3 text-sm text-bad">
          <p>{error.text}</p>
          {error.newCode && mode && (
            <button type="button" className="mt-1 font-semibold underline underline-offset-4" disabled={working || cooldown > 0} onClick={() => void sendCode("resend")}>
              {cooldown > 0 ? `Send a new code in ${cooldown}s` : "Send a new code"}
            </button>
          )}
        </div>
      )}

      {/* Clerk's bot protection mounts here (sign-up CAPTCHA); Protect's challenge widget in the box below. */}
      <div id="clerk-captcha" className="mt-3 empty:hidden" />
      <div ref={protectRef} className="mt-3" hidden={!protectVisible} />

      {!mode && (
        <p className="mt-5 text-xs leading-relaxed text-ink-3">
          New to PatronWire? The same code creates your free account, with Pro free for the first {TRIAL_DAYS} days and no card. By continuing you agree to the{" "}
          {/* A new tab, not PendingLink: the sheet lives on ?signin=1, so any navigation in this tab (client-side
              included) closes it and drops the email typed so far. SignInHost leaves target="_blank" links alone. */}
          <a className="underline underline-offset-2 hover:text-ink" href="/terms" target="_blank" rel="noopener">Terms</a> and{" "}
          <a className="underline underline-offset-2 hover:text-ink" href="/privacy" target="_blank" rel="noopener">Privacy Policy</a>.
        </p>
      )}
    </div>
  );
}
