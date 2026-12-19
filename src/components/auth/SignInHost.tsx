"use client";
/**
 * The sign-in sheet, once per site (root layout). It opens whenever the URL has ?signin=1 (optionally
 * &next=/path, same-origin relative paths only) and, once signed in, goes to `next` (default /dashboard) with the two
 * parameters dropped. Closing it (×, Esc, the backdrop) drops them too, so a reload does not open it again.
 *
 * A native <dialog> shown with showModal(): the top layer, Esc and focus handling for free; a centred pane on
 * larger screens, a bottom sheet on phones. Links anywhere to "?signin=1…" open it in place without a page load,
 * and a sign-in that was waiting for its emailed code when the page went away opens again on the code field.
 */
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useAuth } from "@clerk/nextjs";
import { EmailCodeForm } from "./EmailCodeForm";
import { DEFAULT_NEXT, NEXT_PARAM, SIGNIN_PARAM, clearPendingSignIn, readPendingSignIn, safeNext, withSignIn, withoutSignIn } from "./signInState";

export function SignInHost() {
  // useSearchParams needs a Suspense boundary on statically rendered pages; nothing shows until it is wanted.
  return (
    <Suspense fallback={null}>
      <Host />
    </Suspense>
  );
}

function Host() {
  const params = useSearchParams();
  const router = useRouter();
  const { isLoaded, isSignedIn } = useAuth();
  const wanted = params.get(SIGNIN_PARAM) === "1";
  const next = safeNext(params.get(NEXT_PARAM)) ?? DEFAULT_NEXT;
  const ref = useRef<HTMLDialogElement>(null);
  const [leaving, setLeaving] = useState(false);
  const leavingRef = useRef(false);
  const downOnBackdrop = useRef(false);

  // The URL decides: open with it, close without it.
  useEffect(() => {
    const dlg = ref.current;
    if (!dlg) return;
    if (wanted && !dlg.open) {
      dlg.showModal();
      document.documentElement.style.overflow = "hidden";
    } else if (!wanted && dlg.open) {
      dlg.close();
    }
  }, [wanted]);

  /** Signed in: on to `next` (replace, so Back does not reopen the sheet). The sheet says so until the page changes. */
  const leave = useCallback(() => {
    if (leavingRef.current) return;
    leavingRef.current = true;
    setLeaving(true);
    router.replace(next);
  }, [next, router]);

  // Already signed in when the sheet is asked for (a "Sign in" link, a members-only page): straight on.
  useEffect(() => {
    if (!wanted || !isLoaded || !isSignedIn || leavingRef.current) return;
    const t = window.setTimeout(leave, 0);
    return () => window.clearTimeout(t);
  }, [wanted, isLoaded, isSignedIn, leave]);

  // A sign-in waiting for its code when the page went away: open again where it was, once per page load.
  const resumeChecked = useRef(false);
  useEffect(() => {
    if (!isLoaded || resumeChecked.current) return;
    resumeChecked.current = true;
    if (isSignedIn) {
      clearPendingSignIn();
      return;
    }
    if (wanted) return; // opening anyway; the form picks the code step up itself
    const p = readPendingSignIn();
    if (p) window.history.replaceState(null, "", withSignIn(window.location.href, p.next));
  }, [isLoaded, isSignedIn, wanted]);

  // Any link to ?signin=1 on this site opens the sheet in place (no page load). Capture phase, so it runs before
  // Next.js's own link handling, which then sees defaultPrevented and stands down.
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a || (a.target && a.target !== "_self") || a.hasAttribute("download")) return;
      let url: URL;
      try {
        url = new URL(a.href, window.location.href);
      } catch {
        return;
      }
      if (url.origin !== window.location.origin || url.searchParams.get(SIGNIN_PARAM) !== "1") return;
      e.preventDefault();
      window.history.pushState(null, "", withSignIn(window.location.href, url.searchParams.get(NEXT_PARAM)));
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, []);

  const onClose = () => {
    document.documentElement.style.overflow = "";
    if (!leavingRef.current) clearPendingSignIn(); // closed by hand: not opened again on the next page
    leavingRef.current = false;
    setLeaving(false);
    const here = new URL(window.location.href);
    // null state: Next.js takes the new URL as its own and useSearchParams follows.
    if (here.searchParams.has(SIGNIN_PARAM)) window.history.replaceState(null, "", withoutSignIn(here.href));
  };

  return (
    <dialog
      ref={ref}
      aria-labelledby="pw-signin-title"
      onClose={onClose}
      onPointerDown={(e) => {
        downOnBackdrop.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (downOnBackdrop.current && e.target === e.currentTarget) ref.current?.close();
        downOnBackdrop.current = false;
      }}
      className={[
        "m-auto w-[min(28rem,calc(100vw-2rem))] max-w-none max-h-[min(92dvh,46rem)] overflow-y-auto overscroll-contain",
        "rounded-[var(--r-xl)] border border-line bg-[var(--pane-solid)] p-0 text-ink shadow-[var(--shadow-lift)]",
        "backdrop:bg-[color-mix(in_srgb,var(--bg)_45%,transparent)] backdrop:backdrop-blur-md",
        "transition-[opacity,translate] duration-200 ease-out starting:open:translate-y-3 starting:open:opacity-0 motion-reduce:transition-none",
        // Phones: a bottom sheet.
        "max-sm:mx-0 max-sm:mb-0 max-sm:w-full max-sm:max-h-[92dvh] max-sm:rounded-b-none max-sm:border-b-0 max-sm:starting:open:translate-y-full",
      ].join(" ")}
    >
      <div className="relative px-6 pb-[max(1.75rem,env(safe-area-inset-bottom))] pt-6 sm:px-8 sm:pb-8 sm:pt-8">
        <div className="mx-auto mb-5 h-1.5 w-10 rounded-full bg-fill-3 sm:hidden" aria-hidden="true" />
        {wanted &&
          (leaving ? (
            <div className="py-6" role="status" aria-live="polite">
              <p className="eyebrow">PatronWire</p>
              <h2 id="pw-signin-title" className="h2 mt-2">You&rsquo;re signed in.</h2>
              <p className="mt-4 flex items-center gap-2 text-ink-2">
                <span className="spinner text-accent" aria-hidden="true" /> Taking you there…
              </p>
            </div>
          ) : (
            <EmailCodeForm next={next} onSignedIn={leave} />
          ))}
        <button
          type="button"
          onClick={() => ref.current?.close()}
          aria-label="Close"
          className="absolute right-3 top-3 grid h-10 w-10 place-items-center rounded-full text-ink-2 transition hover:bg-fill-2 hover:text-ink sm:right-4 sm:top-4"
        >
          <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <path d="M6 6l12 12M18 6 6 18" />
          </svg>
        </button>
      </div>
    </dialog>
  );
}
