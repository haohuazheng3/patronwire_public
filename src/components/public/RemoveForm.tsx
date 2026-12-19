"use client";
/**
 * Removal / opt-out request → POST /api/remove {url, email, relation, reason, website} (docs/contracts.md).
 * `?url=` pre-fills the page to remove (creator pages link here). Processed within 7 days.
 */
import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";

function Inner({ email }: { email: string }) {
  const sp = useSearchParams();
  const initialUrl = (sp.get("url") ?? "").slice(0, 500);
  const [state, setState] = useState<"idle" | "busy" | "done" | "error">("idle");

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (state === "busy") return;
    const f = new FormData(e.currentTarget);
    const body = {
      url: String(f.get("url") ?? "").trim(),
      email: String(f.get("email") ?? "").trim(),
      relation: String(f.get("relation") ?? "") || undefined,
      reason: String(f.get("reason") ?? "").trim() || undefined,
      website: String(f.get("website") ?? ""),
    };
    setState("busy");
    try {
      const r = await fetch("/api/remove", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      if (!r.ok) throw new Error(String(r.status));
      setState("done");
    } catch {
      setState("error");
    }
  }

  if (state === "done") {
    return (
      <div className="pane-2 fade-in p-6" role="status">
        <p className="h3">Request received.</p>
        <p className="mt-2 text-ink-2">
          We process removal requests within 7 days and confirm by email. If we need to verify that you own the show or brand, we&apos;ll ask from {email}.
        </p>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <div>
        <label className="label" htmlFor="r-url">Page or outlet to remove</label>
        <input id="r-url" className="input" name="url" type="text" inputMode="url" required maxLength={500} defaultValue={initialUrl} placeholder="https://patronwire.com/creators/your-show — or your feed / channel URL" />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor="r-email">Your email</label>
          <input id="r-email" className="input" name="email" type="email" autoComplete="email" required maxLength={200} placeholder="you@example.com" />
        </div>
        <div>
          <label className="label" htmlFor="r-relation">You are</label>
          <select id="r-relation" className="select input" name="relation" defaultValue="creator">
            <option value="creator">The creator / show owner</option>
            <option value="brand">The brand</option>
            <option value="other">Someone else</option>
          </select>
        </div>
      </div>
      <div>
        <label className="label" htmlFor="r-reason">Anything we should know (optional)</label>
        <textarea id="r-reason" className="textarea" name="reason" maxLength={3000} placeholder="E.g. remove the whole show, or only one entry that isn't a sponsorship." />
      </div>
      <div aria-hidden="true" className="absolute -left-[10000px] h-px w-px overflow-hidden">
        <label htmlFor="r-website">Website</label>
        <input id="r-website" type="text" name="website" tabIndex={-1} autoComplete="off" />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" className="btn btn-primary" data-pending={state === "busy" ? "true" : undefined} disabled={state === "busy"}>
          {state === "busy" ? "Sending" : "Send removal request"}
        </button>
        {state === "error" && (
          <p className="text-sm text-bad" role="alert">
            That didn&apos;t go through. Email <a className="underline underline-offset-4" href={`mailto:${email}?subject=Removal%20request`}>{email}</a> instead.
          </p>
        )}
      </div>
    </form>
  );
}

function Skeleton() {
  return (
    <div className="space-y-4" aria-hidden="true">
      <div className="skeleton h-12 w-full rounded-[var(--r-md)]" />
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="skeleton h-12 rounded-[var(--r-md)]" />
        <div className="skeleton h-12 rounded-[var(--r-md)]" />
      </div>
      <div className="skeleton h-32 w-full rounded-[var(--r-md)]" />
      <div className="skeleton h-11 w-52 rounded-full" />
    </div>
  );
}

export function RemoveForm({ email }: { email: string }) {
  return (
    <Suspense fallback={<Skeleton />}>
      <Inner email={email} />
    </Suspense>
  );
}
