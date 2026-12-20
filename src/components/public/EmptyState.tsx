import type { ReactNode } from "react";
import { PendingLink } from "@/components/ui/PendingLink";

/**
 * Honest empty state. `kind="first-run"`: no snapshot has been published yet (fresh install) — say so, never
 * show placeholder numbers. `kind="none"`: the data exists but nothing matches.
 */
export function EmptyState({
  title,
  body,
  kind = "none",
  action,
  className = "",
}: {
  title?: string;
  body?: ReactNode;
  kind?: "first-run" | "none";
  action?: { href: string; label: string };
  className?: string;
}) {
  const t = title ?? (kind === "first-run" ? "The first data run hasn't published yet" : "Nothing here yet");
  const b =
    body ??
    (kind === "first-run"
      ? "PatronWire publishes a new snapshot of its data after each hourly run. This page fills in by itself once the first one is out."
      : "Try a broader filter, or check back after the next update.");
  return (
    <div className={`pane-2 flex flex-col items-start gap-3 p-6 sm:p-8 ${className}`} role="status">
      <span className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-[.14em] text-ink-3">
        <span className={kind === "first-run" ? "dot dot-live" : "dot"} aria-hidden="true" />
        {kind === "first-run" ? "Waiting for the wire" : "Empty"}
      </span>
      <p className="h3">{t}</p>
      <div className="max-w-prose text-[0.95rem] leading-relaxed text-ink-2">{b}</div>
      {action && (
        <PendingLink href={action.href} className="btn btn-ghost btn-sm mt-1">
          {action.label}
        </PendingLink>
      )}
    </div>
  );
}
