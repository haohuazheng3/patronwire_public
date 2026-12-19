"use client";
/** "Manage billing": opens Stripe's customer portal (card, invoices, cancel). Lights up on tap; errors inline. */
import { useEffect, useState } from "react";
import { postPortal } from "./billingClient";

export function PortalButton({
  className = "btn btn-ghost btn-sm",
  label = "Manage billing",
  returnTo,
}: {
  className?: string;
  label?: string;
  /** Path to come back to from the portal (default /dashboard?tab=plan). */
  returnTo?: string;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Back from Stripe with the back button: the page may come from the back/forward cache still spinning.
  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => {
      if (e.persisted) setPending(false);
    };
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, []);
  const open = async () => {
    if (pending) return;
    setPending(true);
    setError(null);
    const r = await postPortal(returnTo);
    if (r.ok) {
      window.location.assign(r.url);
      return;
    }
    setPending(false);
    setError(r.message);
  };
  return (
    <span className="inline-flex flex-col items-start gap-1">
      <button type="button" className={className} data-pending={pending || undefined} aria-busy={pending} onClick={() => void open()}>
        {pending ? "Opening billing" : label}
      </button>
      {error && (
        <span role="alert" className="text-xs text-bad">
          {error}
        </span>
      )}
    </span>
  );
}
