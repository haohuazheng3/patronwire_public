"use client";
/**
 * A panel that could not load (most often: the database is suspended, over its compute quota, or unreachable). The
 * tabs and the toolbar stay usable; /api/health tells whether the store and the database answer.
 */
export default function AdminPanelError({ error, retry }: { error: unknown; retry: () => void }) {
  const e = error instanceof Error ? error : null;
  const digest = (e as (Error & { digest?: string }) | null)?.digest;
  return (
    <section className="pane p-5 sm:p-6" style={{ borderColor: "var(--bad)" }}>
      <p className="eyebrow">This panel failed to load</p>
      {/* Production redacts server errors (React's generic or minified message): show a plain headline instead. */}
      <h2 className="h3 mt-1 text-bad">{e?.message && !/^(An error occurred in the Server Components render|Minified React error)/.test(e.message) ? e.message : "Server error while reading the data"}</h2>
      <p className="mt-2 text-sm leading-relaxed text-ink-2">
        Usually the database: Neon may be suspended, out of compute hours, or unreachable. The full error is in the Vercel function log
        {digest ? (
          <>
            {" "}
            (digest <code className="kbd">{digest}</code>)
          </>
        ) : null}
        . <a href="/api/health?deep=1" target="_blank" rel="noreferrer" className="underline">Deep health</a> shows which part is down.
      </p>
      <button type="button" className="btn btn-ink btn-sm mt-4" onClick={() => retry()}>
        Try again
      </button>
    </section>
  );
}
