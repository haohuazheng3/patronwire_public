"use client";
/**
 * Who is looking at a brand page, decided in the browser (public pages stay static: no cookies on the server).
 * Visitors are known from the Clerk session alone (no request). Signed-in people make one request to
 * /api/live/brand/[slug]: 200 = a paid plan (and the fresh rows come back with it), 402 = Free.
 * The fresh-rows gate, the history gate and the contact reveal all read this one answer.
 */
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { useAuth } from "@clerk/nextjs";
import type { SponsorshipRow } from "@/lib/readmodel/types";

export type Access =
  | { state: "loading" }
  | { state: "anon" }
  | { state: "free" }
  | { state: "paid"; plan: string; fresh: SponsorshipRow[] }
  | { state: "error" };

const Ctx = createContext<Access>({ state: "loading" });

export function useBrandAccess(): Access {
  return useContext(Ctx);
}

export function BrandAccessProvider({ slug, children }: { slug: string; children: ReactNode }) {
  const { isLoaded, isSignedIn } = useAuth();
  const [fetched, setFetched] = useState<{ slug: string; access: Access } | null>(null);

  useEffect(() => {
    if (!isLoaded || !isSignedIn) return;
    let alive = true;
    fetch(`/api/live/brand/${encodeURIComponent(slug)}`, { cache: "no-store" })
      .then(async (r) => {
        if (!alive) return;
        if (r.status === 401) setFetched({ slug, access: { state: "anon" } });
        else if (r.status === 402) setFetched({ slug, access: { state: "free" } });
        else if (r.ok) {
          const j = (await r.json()) as { fresh?: SponsorshipRow[]; plan?: string };
          if (alive) setFetched({ slug, access: { state: "paid", plan: j.plan ?? "scout", fresh: Array.isArray(j.fresh) ? j.fresh : [] } });
        } else setFetched({ slug, access: { state: "error" } });
      })
      .catch(() => {
        if (alive) setFetched({ slug, access: { state: "error" } });
      });
    return () => {
      alive = false;
    };
  }, [isLoaded, isSignedIn, slug]);

  const access: Access = !isLoaded ? { state: "loading" } : !isSignedIn ? { state: "anon" } : fetched?.slug === slug ? fetched.access : { state: "loading" };
  return <Ctx.Provider value={access}>{children}</Ctx.Provider>;
}
