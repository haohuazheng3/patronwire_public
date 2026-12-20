"use client";
/**
 * Last-resort error page (the root layout itself failed). It renders its own document, so it brings the design
 * system's stylesheet and theme along, and reports the failure to /api/errors (the error inbox, source "client").
 */
import { useEffect, useState } from "react";
import "./globals.css";
import { THEME_BOOT } from "@/lib/theme";
import { reloadForStaleBuild, staleBuildReloadPending } from "@/lib/staleBuild";

function report(error: unknown) {
  try {
    const e = error instanceof Error ? (error as Error & { digest?: string }) : null;
    const body = JSON.stringify({
      message: (e?.message || String(error) || "global error").slice(0, 500),
      stack: e?.stack?.slice(0, 4000),
      digest: e?.digest,
      url: location.href.slice(0, 500),
      kind: "global-error",
    });
    // keepalive: the person may leave or reload right away.
    void fetch("/api/errors", { method: "POST", headers: { "content-type": "application/json" }, body, keepalive: true }).catch(() => {});
  } catch {
    /* reporting must never throw */
  }
}

export default function GlobalError({ error, retry }: { error: unknown; retry: () => void }) {
  // A script file of the previous deployment that is gone: reload once for the current build (lib/staleBuild.ts)
  // instead of showing and reporting an error. Decided at the first render; the effect sets the once-only mark.
  const [reloading] = useState(() => staleBuildReloadPending(error));
  useEffect(() => {
    if (reloadForStaleBuild(error)) return;
    report(error);
  }, [error]);
  if (reloading) {
    return (
      <html lang="en" suppressHydrationWarning>
        <head>
          <title>PatronWire</title>
          <meta name="robots" content="noindex" />
          <script dangerouslySetInnerHTML={{ __html: THEME_BOOT }} />
        </head>
        <body aria-busy="true" />
      </html>
    );
  }
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <title>Something went wrong · PatronWire</title>
        <meta name="robots" content="noindex" />
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT }} />
      </head>
      <body className="flex min-h-screen items-center justify-center px-4">
        <div className="field" aria-hidden="true" />
        <main className="pane pane-xl w-full max-w-md p-7 sm:p-9">
          <p className="eyebrow">PatronWire</p>
          <h1 className="h2 mt-2">Something broke on our side.</h1>
          <p className="mt-3 text-sm leading-relaxed text-ink-2">
            The error has been reported automatically. Try again — if it keeps happening, email{" "}
            <a href="mailto:contact@patronwire.com" className="underline underline-offset-2">
              contact@patronwire.com
            </a>
            .
          </p>
          <div className="mt-6 flex flex-wrap gap-2">
            <button type="button" className="btn btn-primary" onClick={() => retry()}>
              Try again
            </button>
            {/* A plain anchor on purpose: a full load of the home page, not a client navigation inside a broken app. */}
            <a href="/" className="btn btn-ghost">
              Home page
            </a>
          </div>
        </main>
      </body>
    </html>
  );
}
