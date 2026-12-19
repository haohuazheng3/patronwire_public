"use client";
/**
 * Route-level error screen. Reports once to POST /api/errors ({message, stack?, url?, kind}) and offers a retry
 * (re-fetches the segment) plus a way home. The layout (header, footer) stays in place.
 */
import { useEffect, useRef, useState } from "react";
import { PendingLink } from "@/components/ui/PendingLink";

function describe(error: unknown): { message: string; stack?: string; digest?: string } {
  if (error instanceof Error) {
    const digest = (error as Error & { digest?: string }).digest;
    return { message: error.message || error.name || "Error", stack: error.stack?.slice(0, 4000), digest };
  }
  return { message: typeof error === "string" ? error : "Unknown error" };
}

export default function RouteError({ error, retry }: { error: unknown; reset: () => void; retry: () => void }) {
  const sent = useRef(false);
  const [busy, setBusy] = useState(false);
  const info = describe(error);

  useEffect(() => {
    if (sent.current) return;
    sent.current = true;
    const body = JSON.stringify({
      message: (info.digest ? `[${info.digest}] ` : "") + info.message.slice(0, 500),
      stack: info.stack,
      url: typeof window !== "undefined" ? window.location.href.slice(0, 500) : undefined,
      kind: "client",
    });
    fetch("/api/errors", { method: "POST", headers: { "content-type": "application/json" }, body, keepalive: true }).catch(() => {});
  }, [info.digest, info.message, info.stack]);

  return (
    <div className="container-narrow py-16 sm:py-24">
      <section className="pane pane-xl p-8 text-center sm:p-12" role="alert">
        <p className="eyebrow">Something broke</p>
        <h1 className="h1 mt-3">This page hit an error</h1>
        <p className="lede mx-auto mt-4 max-w-md">It&apos;s been reported to us automatically. Trying again usually works; if it doesn&apos;t, the rest of the site is fine.</p>
        {info.digest && <p className="num mt-3 text-xs text-ink-3">Reference {info.digest}</p>}
        <div className="mt-8 flex flex-wrap justify-center gap-3">
          <button
            type="button"
            className="btn btn-primary"
            data-pending={busy ? "true" : undefined}
            onClick={() => {
              setBusy(true);
              retry();
              setTimeout(() => setBusy(false), 1500);
            }}
          >
            Try again
          </button>
          <PendingLink href="/" className="btn btn-ghost">Go home</PendingLink>
        </div>
      </section>
    </div>
  );
}
