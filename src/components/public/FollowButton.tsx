"use client";
/**
 * Follow a brand or creator: every event about it alerts you (POST/DELETE /api/follows, docs/contracts.md).
 * Optimistic: the button flips the moment it is pressed and rolls back with a message if the server says no
 * (plan limit → 402 with a link to plans). Visitors go to the sign-in sheet and come back to this page.
 */
import { useEffect, useState } from "react";
import { useAuth } from "@clerk/nextjs";
import { PendingLink } from "@/components/ui/PendingLink";
import { Icon } from "./Icon";

export function FollowButton({ targetType, slug, name, signInHref, primary = true }: { targetType: "brand" | "creator"; slug: string; name: string; signInHref: string; primary?: boolean }) {
  const { isLoaded, isSignedIn } = useAuth();
  const [following, setFollowing] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; upgrade?: boolean } | null>(null);

  useEffect(() => {
    if (!isLoaded || !isSignedIn) return;
    let alive = true;
    fetch(`/api/follows?targetType=${targetType}&slug=${encodeURIComponent(slug)}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((j: { following?: boolean } | null) => {
        if (alive) setFollowing(Boolean(j?.following));
      })
      .catch(() => {
        if (alive) setFollowing(false);
      });
    return () => {
      alive = false;
    };
  }, [isLoaded, isSignedIn, targetType, slug]);

  const cls = primary ? "btn btn-primary" : "btn btn-ghost";

  if (!isLoaded) return <span className="skeleton block h-11 w-36 rounded-full" aria-hidden="true" />;
  if (!isSignedIn) {
    return (
      <a href={signInHref} className={cls}>
        <Icon name="bell" size={16} /> Follow {targetType === "brand" ? "brand" : "creator"}
      </a>
    );
  }

  async function toggle() {
    if (busy || following === null) return;
    const next = !following;
    setFollowing(next); // optimistic
    setBusy(true);
    setMsg(null);
    try {
      const r = await fetch("/api/follows", {
        method: next ? "POST" : "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(next ? { targetType, slug } : { targetType, slug }),
      });
      if (r.status === 402) {
        const j = (await r.json().catch(() => ({}))) as { limit?: number; plan?: string };
        setFollowing(!next);
        setMsg({ text: `Your ${j.plan ? j.plan.charAt(0).toUpperCase() + j.plan.slice(1) : "current"} plan follows up to ${j.limit ?? "a few"} ${targetType}s.`, upgrade: true });
        return;
      }
      if (!r.ok) throw new Error(String(r.status));
      setMsg({ text: next ? `Following ${name}. We'll alert you when it sponsors someone new.` : `Stopped following ${name}.` });
    } catch {
      setFollowing(!next); // roll back
      setMsg({ text: "Couldn't save that. Please try again." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col items-start gap-2">
      <button
        type="button"
        className={following ? "btn btn-ghost" : cls}
        aria-pressed={following === true}
        disabled={following === null}
        data-pending={busy ? "true" : undefined}
        onClick={() => void toggle()}
      >
        <Icon name={following ? "check" : "bell"} size={16} />
        {following === null ? "Follow" : following ? "Following" : `Follow ${targetType === "brand" ? "brand" : "creator"}`}
      </button>
      <p className="min-h-[1.25rem] text-sm text-ink-3" aria-live="polite">
        {msg?.text}{" "}
        {msg?.upgrade && (
          <PendingLink href="/pricing" className="font-medium text-accent-text underline underline-offset-4">See plans</PendingLink>
        )}
      </p>
    </div>
  );
}
