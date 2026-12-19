/**
 * What Clerk said went wrong, read off the error it throws or returns, and the sentence we show for it.
 *
 * An API error (ClerkAPIResponseError) names the cause in `errors[0]`: "form_code_incorrect", with its sentence. The
 * object's own `code` is "api_response_error" for every one of them (@clerk/shared 4.x), so it says nothing and is
 * read only when there is no entry. PickupChecker, 2026-12-05: all twelve sign-in errors of a day were logged as
 * "api_response_error" because the code was read off the wrong field, and nobody saw our friendlier sentence.
 */
export interface ClerkErrorLike {
  code?: string;
  longMessage?: string;
  message?: string;
  errors?: { code?: string; longMessage?: string; message?: string }[];
}

/** Clerk's code for the cause ("form_code_incorrect", "verification_expired"), where there is one. */
export function clerkCode(e: unknown): string | undefined {
  const err = e as ClerkErrorLike | null | undefined;
  return err?.errors?.[0]?.code || err?.code || undefined;
}

/** Clerk's own sentence (English) for the cause, the long form first. */
export function clerkSentence(e: unknown): string | undefined {
  const err = e as ClerkErrorLike | null | undefined;
  const first = err?.errors?.[0];
  return first?.longMessage || first?.message || err?.longMessage || err?.message || undefined;
}

/** Our sentence per Clerk code: plain, and always says what to do next. */
export const CLERK_COPY: Readonly<Record<string, string>> = Object.freeze({
  form_code_incorrect: "That code isn't right. Check the newest email from us and try again.",
  verification_expired: "That code has expired. Send a new one.",
  verification_failed: "Too many wrong codes. Send a new one.",
  verification_missing: "Send a code first.",
  too_many_requests: "Too many tries. Wait a minute, then try again.",
  rate_limit_exceeded: "Too many tries. Wait a minute, then try again.",
  form_param_format_invalid: "Enter a valid email address.",
  form_param_nil: "Enter your email address.",
  form_identifier_exists: "That email already has an account. Send the code again to sign in.",
  form_identifier_not_found: "There's no account with that email yet.",
  user_locked: "This account is locked for now. Try again later.",
  not_allowed_access: "This email address can't be used here.",
  captcha_invalid: "The security check didn't pass. Reload the page and try again.",
  captcha_missing_token: "The security check didn't load. Reload the page and try again.",
  protect_check_script_load_failed: "The security check didn't load. Reload the page and try again.",
  protect_check_execution_failed: "The security check didn't pass. Reload the page and try again.",
  protect_check_invalid_sdk_url: "The security check couldn't start. Reload the page and try again.",
  protect_check_invalid_script: "The security check couldn't start. Reload the page and try again.",
  protect_check_loop: "The security check couldn't finish. Reload the page and try again.",
  network_error: "Can't reach the sign-in service. Check your connection and try again.",
});

/** Codes worth matching by prefix (Clerk adds variants). */
const PREFIXES: [string, string][] = [
  ["captcha_", "The security check didn't pass. Reload the page and try again."],
  ["protect_check", "The security check didn't pass. Reload the page and try again."],
];

/** What the form shows: our sentence for the cause, else Clerk's own, else `fallback`. */
export function clerkMessage(e: unknown, fallback = "Something went wrong. Try again."): string {
  const code = clerkCode(e);
  if (code && Object.hasOwn(CLERK_COPY, code)) return CLERK_COPY[code];
  if (code) for (const [p, text] of PREFIXES) if (code.startsWith(p)) return text;
  if (isNetworkError(e)) return CLERK_COPY.network_error;
  return clerkSentence(e) ?? fallback;
}

/** A fetch that never reached Clerk (offline, blocked). */
export function isNetworkError(e: unknown): boolean {
  const err = e as { name?: string; message?: string } | null;
  return err?.name === "TypeError" && /fetch|network|load failed/i.test(err?.message ?? "");
}

/** Did Clerk answer "no account with this address"? Then the address signs up instead. */
export function isUnknownAddress(e: unknown): boolean {
  const err = e as ClerkErrorLike | null | undefined;
  if (clerkCode(e) === "form_identifier_not_found") return true;
  return /not found|couldn't find|no account/i.test([clerkSentence(e), err?.longMessage, err?.message].filter(Boolean).join(" "));
}

/**
 * Did Clerk answer "this code was already used"? Then the address is verified and pressing Verify again can only say
 * so (PickupChecker 2026-12-08: eight presses, then "too_many_requests", no account). Read the attempt's status instead.
 */
export function isAlreadyVerified(e: unknown): boolean {
  return clerkCode(e) === "verification_already_verified";
}

/** "You're already signed in": the session exists, so the form only has to move on. */
export function isAlreadySignedIn(e: unknown): boolean {
  const code = clerkCode(e);
  return code === "session_exists" || code === "identifier_already_signed_in";
}

/** Errors that a new code fixes: the form offers "Send a new code" next to them. */
export function needsNewCode(e: unknown): boolean {
  const code = clerkCode(e);
  return code === "verification_expired" || code === "verification_failed";
}
