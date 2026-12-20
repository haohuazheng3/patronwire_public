"use client";
/**
 * Keeps this device's notifications in step with the session, from a component every page renders inside the Clerk
 * provider (the header's AuthNav):
 *  - the session ends while a page is open (signed out here or in another tab) → the device is taken off the
 *    account (lib/push/client.ts forgetDeviceOnSignOut), so the next person at this browser does not get the
 *    previous member's alerts;
 *  - a member signs in on an open page, or a page loads signed in on a device still marked signed out → the mark is
 *    lifted and the device linked again when notifications are still allowed. PwaBoot cannot do this part: it sits
 *    outside the Clerk provider and backs off for hours after a sign-out.
 * A page that loads signed out does nothing here: a session that merely ran out must not switch a device off, the
 * member still expects their alerts on it.
 */
import { useEffect, useRef } from "react";
import { clearSignedOut, forgetDeviceOnSignOut, keepSubscribed, signedOutRecently } from "@/lib/push/client";

export function usePushSession(isLoaded: boolean, isSignedIn: boolean | undefined): void {
  const was = useRef<boolean | null>(null);
  useEffect(() => {
    if (!isLoaded) return;
    const signedIn = Boolean(isSignedIn);
    const before = was.current;
    was.current = signedIn;
    if (!signedIn) {
      if (before === true) void forgetDeviceOnSignOut();
      return;
    }
    if (before === false || signedOutRecently()) {
      clearSignedOut();
      void keepSubscribed();
    }
  }, [isLoaded, isSignedIn]);
}
