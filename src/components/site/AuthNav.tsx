"use client";
import { useAuth } from "@clerk/nextjs";
import { PendingLink } from "@/components/ui/PendingLink";
import { usePushSession } from "@/components/push/usePushSession";

/** Right side of the header: "Sign in" + "Start free" for visitors, "Dashboard" for members. */
export function AuthNav() {
  const { isLoaded, isSignedIn } = useAuth();
  // On every page, inside the Clerk provider: a session that ends takes this device's notifications with it.
  usePushSession(isLoaded, isSignedIn);
  if (!isLoaded) return <div className="skeleton h-9 w-28 rounded-full" aria-hidden="true" />;
  if (isSignedIn) {
    return (
      <PendingLink href="/dashboard" className="btn btn-ink btn-sm">
        Dashboard
      </PendingLink>
    );
  }
  return (
    <div className="flex items-center gap-1.5">
      <a href="?signin=1" className="btn btn-quiet btn-sm hidden sm:inline-flex">Sign in</a>
      <a href="?signin=1" className="btn btn-primary btn-sm">Start free</a>
    </div>
  );
}
