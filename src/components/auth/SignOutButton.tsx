"use client";
/**
 * "Sign out" for the dashboard. Lights up on tap, signs out of Clerk, then loads `redirectTo` afresh so nothing of
 * the member's pages stays in the client router's memory.
 */
import { useState } from "react";
import { useClerk } from "@clerk/nextjs";
import { clearPendingSignIn } from "./signInState";

export function SignOutButton({
  className = "btn btn-ghost btn-sm",
  label = "Sign out",
  redirectTo = "/",
}: {
  className?: string;
  label?: string;
  /** A path on this site. */
  redirectTo?: string;
}) {
  const { signOut } = useClerk();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const to = redirectTo.startsWith("/") && !redirectTo.startsWith("//") ? redirectTo : "/";

  const onClick = async () => {
    if (pending) return;
    setPending(true);
    setFailed(false);
    clearPendingSignIn();
    try {
      await signOut();
      window.location.assign(to);
    } catch {
      setPending(false);
      setFailed(true);
    }
  };

  return (
    <span className="inline-flex flex-col items-start gap-1">
      <button type="button" className={className} data-pending={pending || undefined} aria-busy={pending} onClick={() => void onClick()}>
        {pending ? "Signing out" : label}
      </button>
      {failed && (
        <span role="alert" className="text-xs text-bad">
          Couldn&rsquo;t sign out. Check your connection and try again.
        </span>
      )}
    </span>
  );
}
