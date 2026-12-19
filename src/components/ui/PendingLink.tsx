"use client";
/**
 * Drop-in for next/link: lights up the moment it is tapped (data-pending="true" while the navigation is pending,
 * via Next 16 `useLinkStatus`) and prefetches on intent only — hover, touch, focus — never on viewport entry.
 * Viewport prefetch turns every page view into dozens of function invocations on Vercel. Use this for every
 * internal link; pass prefetch={true} only for a link that must be instant (rare).
 */
import Link, { useLinkStatus } from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useLayoutEffect, useRef, type ComponentProps, type RefObject } from "react";

export const NAV_EVENT = "pw:nav";
export interface NavEventDetail { href: string; pending: boolean }

function PendingProbe({ anchor }: { anchor: RefObject<HTMLAnchorElement | null> }) {
  const { pending } = useLinkStatus();
  useLayoutEffect(() => {
    const el = anchor.current;
    if (!el) return;
    if (!pending) { el.removeAttribute("data-pending"); return; }
    el.setAttribute("data-pending", "true");
    const href = el.href;
    window.dispatchEvent(new CustomEvent<NavEventDetail>(NAV_EVENT, { detail: { href, pending: true } }));
    return () => { window.dispatchEvent(new CustomEvent<NavEventDetail>(NAV_EVENT, { detail: { href, pending: false } })); };
  }, [pending, anchor]);
  return null;
}

export type PendingLinkProps = ComponentProps<typeof Link>;

export function PendingLink({ children, ref, href, prefetch, onMouseEnter, onTouchStart, onFocus, ...props }: PendingLinkProps) {
  const router = useRouter();
  const own = useRef<HTMLAnchorElement | null>(null);
  const prefetched = useRef(false);
  const setRef = useCallback((el: HTMLAnchorElement | null) => {
    own.current = el;
    if (typeof ref === "function") ref(el);
    else if (ref) ref.current = el;
  }, [ref]);
  const intent = () => {
    if (prefetch === true || prefetched.current || typeof href !== "string" || !href.startsWith("/")) return;
    prefetched.current = true;
    try { router.prefetch(href); } catch { /* offline: the click still navigates */ }
  };
  return (
    <Link
      {...props}
      href={href}
      ref={setRef}
      prefetch={prefetch === true ? true : false}
      onMouseEnter={(e) => { onMouseEnter?.(e); intent(); }}
      onTouchStart={(e) => { onTouchStart?.(e); intent(); }}
      onFocus={(e) => { onFocus?.(e); intent(); }}
    >
      {children}
      <PendingProbe anchor={own} />
    </Link>
  );
}
