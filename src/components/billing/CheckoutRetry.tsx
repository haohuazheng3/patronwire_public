"use client";
/**
 * The success page while Stripe has not confirmed the subscription yet: re-checks by itself a few times (each check
 * re-renders the server page, which asks Stripe again), then leaves a button. Never a full-page spinner.
 */
import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";

const AUTO_TRIES = 4;
const AUTO_DELAY_MS = 3500;

export function CheckoutRetry({ auto = true }: { auto?: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [tries, setTries] = useState(0);
  const timer = useRef<number | null>(null);

  useEffect(() => {
    if (!auto || tries >= AUTO_TRIES || pending) return;
    timer.current = window.setTimeout(() => {
      setTries((n) => n + 1);
      start(() => router.refresh());
    }, AUTO_DELAY_MS);
    return () => {
      if (timer.current) window.clearTimeout(timer.current);
    };
  }, [auto, tries, pending, router]);

  const checking = pending || (auto && tries < AUTO_TRIES);
  return (
    <div className="flex flex-wrap items-center gap-3">
      <button type="button" className="btn btn-ink" data-pending={pending || undefined} aria-busy={pending} onClick={() => start(() => router.refresh())}>
        {pending ? "Checking" : "Check again"}
      </button>
      <span className="text-sm text-ink-3" aria-live="polite">
        {checking ? "Checking with Stripe every few seconds…" : "Still waiting? It can take a minute. Your payment is safe either way."}
      </span>
    </div>
  );
}
