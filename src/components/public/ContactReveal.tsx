"use client";
/**
 * The partnerships email a brand lists on its own site (a role address — partnerships@, creators@ — never a
 * person). Not in the page HTML: Scout and up fetch it from /api/brand/[slug]/contact on click.
 */
import { useState } from "react";
import { PendingLink } from "@/components/ui/PendingLink";
import { useBrandAccess } from "./BrandAccess";
import { Icon } from "./Icon";

export function ContactReveal({ slug, signInHref }: { slug: string; signInHref: string }) {
  const access = useBrandAccess();
  const [state, setState] = useState<{ s: "idle" } | { s: "busy" } | { s: "ok"; email: string | null } | { s: "error" } | { s: "upgrade" }>({ s: "idle" });

  async function reveal() {
    setState({ s: "busy" });
    try {
      const r = await fetch(`/api/brand/${encodeURIComponent(slug)}/contact`, { cache: "no-store" });
      if (r.status === 402) return setState({ s: "upgrade" });
      if (!r.ok) throw new Error(String(r.status));
      const j = (await r.json()) as { contactEmail: string | null };
      setState({ s: "ok", email: j.contactEmail && /^[^\s@]+@[^\s@]+$/.test(j.contactEmail) ? j.contactEmail : null });
    } catch {
      setState({ s: "error" });
    }
  }

  const row = (content: React.ReactNode) => (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--r-md)] bg-fill-1 px-4 py-3 ring-1 ring-line">
      <span className="flex items-center gap-2 text-sm text-ink-2">
        <Icon name="mail" size={15} /> Partnerships email
      </span>
      {content}
    </div>
  );

  if (state.s === "ok") {
    return row(
      state.email ? (
        <a href={`mailto:${state.email}`} className="num break-all text-sm font-medium text-ink underline decoration-line-2 underline-offset-4">{state.email}</a>
      ) : (
        <span className="text-sm text-ink-3">Not listed</span>
      ),
    );
  }
  if (access.state === "paid") {
    return row(
      <button type="button" className="btn btn-ghost btn-sm" data-pending={state.s === "busy" ? "true" : undefined} onClick={() => void reveal()} disabled={state.s === "busy"}>
        {state.s === "error" ? "Try again" : "Show email"}
      </button>,
    );
  }
  if (access.state === "anon") return row(<a href={signInHref} className="btn btn-ghost btn-sm">Sign in · Scout</a>);
  if (access.state === "loading") return row(<span className="skeleton inline-block h-8 w-24 rounded-full" aria-hidden="true" />);
  return row(
    <PendingLink href="/pricing" className="btn btn-ghost btn-sm">
      <Icon name="lock" size={13} /> Scout plan
    </PendingLink>,
  );
}
