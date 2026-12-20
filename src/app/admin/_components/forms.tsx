"use client";
/**
 * Forms of the ops console (review, sources, users, messages). Same contract as ActionButton: the control changes the
 * instant it is used, the request runs behind it, a failure restores the old state and explains in a toast.
 */
import { useState } from "react";
import { slugify } from "@/lib/admin/text";
import { isFuture } from "@/lib/admin/format";
import { adminPost, toast, useAdminPost } from "./client";

/* ------------------------------------------------------------------ review: domain candidate → brand */

export function PromoteForm({ domain, suggestedName, categories }: { domain: string; suggestedName: string; categories: { slug: string; name: string }[] }) {
  const [name, setName] = useState(suggestedName);
  const [slug, setSlug] = useState(slugify(suggestedName));
  const [slugTouched, setSlugTouched] = useState(false);
  const [cats, setCats] = useState<string[]>([]);
  const [state, setState] = useState<"idle" | "sending" | "done">("idle");
  const { run } = useAdminPost("/api/admin/candidates");

  const decide = async (action: "reject" | "infra") => {
    setState("done");
    const r = await run({ action, domain }, action === "infra" ? `${domain} marked as infrastructure` : `${domain} rejected`);
    if (!r.ok) setState("idle");
  };

  if (state === "done") return <p className="text-sm text-ink-3">Saved — updating…</p>;
  return (
    <form
      className="grid gap-2"
      onSubmit={async (e) => {
        e.preventDefault();
        setState("sending");
        const r = await run({ action: "promote", domain, name, slug, categories: cats }, `${name} is now a brand (/brands/${slug})`);
        setState(r.ok ? "done" : "idle");
      }}
    >
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="text-xs text-ink-3">
          Name
          <input className="input mt-1 !py-2 !text-sm" value={name} required maxLength={120} onChange={(e) => { setName(e.target.value); if (!slugTouched) setSlug(slugify(e.target.value)); }} />
        </label>
        <label className="text-xs text-ink-3">
          Slug
          <input className="input mt-1 !py-2 font-mono !text-sm" value={slug} required maxLength={80} pattern="[a-z0-9]+(-[a-z0-9]+)*" onChange={(e) => { setSlugTouched(true); setSlug(e.target.value.toLowerCase()); }} />
        </label>
      </div>
      <fieldset>
        <legend className="mb-1 text-xs text-ink-3">Categories (up to 5)</legend>
        <div className="flex flex-wrap gap-1">
          {categories.map((c) => {
            const on = cats.includes(c.slug);
            return (
              <button
                key={c.slug}
                type="button"
                className="chip !px-2.5 !py-1 !text-[11px]"
                aria-pressed={on}
                disabled={!on && cats.length >= 5}
                onClick={() => setCats(on ? cats.filter((x) => x !== c.slug) : [...cats, c.slug])}
              >
                {c.name}
              </button>
            );
          })}
        </div>
      </fieldset>
      <div className="flex flex-wrap gap-1.5 pt-1">
        <button type="submit" className="btn btn-sm btn-ink" disabled={state === "sending"} data-pending={state === "sending" ? "true" : undefined}>
          Promote to brand
        </button>
        <button type="button" className="btn btn-sm btn-ghost" onClick={() => decide("infra")} title="A link shortener, host, podcast platform… never a sponsor">
          Infrastructure
        </button>
        <button type="button" className="btn btn-sm btn-quiet" onClick={() => decide("reject")}>
          Reject
        </button>
      </div>
    </form>
  );
}

/* ------------------------------------------------------------------ sources */

const TOS = ["allowed", "ambiguous", "rss_only", "prohibited"] as const;

export function SourceControls({ sourceKey, enabled, tosStatus, notes }: { sourceKey: string; enabled: boolean; tosStatus: string; notes: string | null }) {
  const [on, setOn] = useState(enabled);
  const [tos, setTos] = useState(tosStatus);
  const [text, setText] = useState(notes ?? "");
  const [saved, setSaved] = useState(notes ?? "");
  const { run } = useAdminPost("/api/admin/sources");

  const toggle = async () => {
    const next = !on;
    if (!next && !window.confirm(`Turn off "${sourceKey}"? Its evidence disappears from public pages at the next hourly publish.`)) return;
    setOn(next);
    const r = await run({ key: sourceKey, enabled: next }, `${sourceKey} ${next ? "enabled" : "disabled"}`);
    if (!r.ok) setOn(!next);
  };
  const changeTos = async (v: string) => {
    const prev = tos;
    setTos(v);
    const r = await run({ key: sourceKey, tosStatus: v }, `${sourceKey}: terms → ${v}`);
    if (!r.ok) setTos(prev);
  };
  const saveNotes = async () => {
    const prev = saved;
    setSaved(text);
    const r = await run({ key: sourceKey, notes: text }, "Notes saved");
    if (!r.ok) setSaved(prev);
  };

  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" role="switch" aria-checked={on} aria-label={`${sourceKey} enabled`} className="toggle" onClick={toggle} />
        <span className={`text-xs font-medium ${on ? "text-ok" : "text-bad"}`}>{on ? "on" : "off — hidden at next publish"}</span>
        <select className="select !w-auto !py-1.5 !text-xs" value={tos} onChange={(e) => changeTos(e.target.value)} aria-label="Terms status">
          {TOS.map((t) => (
            <option key={t} value={t}>{t}</option>
          ))}
        </select>
      </div>
      <div className="flex items-start gap-2">
        <textarea className="textarea !min-h-[3.2rem] !py-2 !text-xs" rows={2} maxLength={2000} value={text} placeholder="Why we may use it, ToS clauses, robots.txt notes…" onChange={(e) => setText(e.target.value)} />
        <button type="button" className="btn btn-sm btn-ghost shrink-0" disabled={text === saved} onClick={saveNotes}>
          {text === saved ? "Saved" : "Save"}
        </button>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ users: comp Pro */

export function CompControls({ userId, compUntil }: { userId: string; compUntil: string | null }) {
  const [days, setDays] = useState(30);
  const [until, setUntil] = useState<string | null>(compUntil);
  const [busy, setBusy] = useState(false);
  const active = isFuture(until);

  const comp = async () => {
    const prev = until;
    const base = Math.max(Date.now(), prev ? Date.parse(prev) : 0);
    setUntil(new Date(base + days * 86_400_000).toISOString()); // optimistic, the server answers with the exact value
    setBusy(true);
    const r = await adminPost("/api/admin/users", { action: "comp", userId, days });
    setBusy(false);
    if (r.ok) {
      setUntil(String(r.data.trialEndsAt ?? ""));
      toast(`Pro until ${String(r.data.trialEndsAt ?? "").slice(0, 10)}`);
    } else {
      setUntil(prev);
      toast(r.error, "bad");
    }
  };
  const end = async () => {
    if (!window.confirm("End the comp now? The account falls back to its paid plan or Free.")) return;
    const prev = until;
    setUntil(new Date().toISOString());
    const r = await adminPost("/api/admin/users", { action: "end_comp", userId });
    if (r.ok) toast("Comp ended");
    else {
      setUntil(prev);
      toast(r.error, "bad");
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className={`whitespace-nowrap text-xs ${active ? "text-ok" : "text-ink-3"}`}>{active && until ? `Pro to ${until.slice(0, 10)}` : "no comp"}</span>
      <select className="select !w-auto !py-1 !text-xs" value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Days of Pro">
        {[7, 14, 30, 90, 365].map((d) => (
          <option key={d} value={d}>+{d} d</option>
        ))}
      </select>
      <button type="button" className="btn btn-sm btn-ghost !py-1" disabled={busy} onClick={comp}>
        Comp Pro
      </button>
      {active && (
        <button type="button" className="btn btn-sm btn-quiet !py-1" onClick={end}>
          End
        </button>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ users: delete account */

/**
 * Erases an account (privacy requests). Two confirmations: a dialog that says what happens, then the account's email
 * typed out — the server checks the typed email again, so a click on the wrong row cannot erase the wrong person.
 */
export function DeleteUserButton({ userId, email }: { userId: string; email: string }) {
  const [state, setState] = useState<"idle" | "busy" | "gone">("idle");
  const { run } = useAdminPost("/api/admin/users");

  const erase = async () => {
    const warning = `Delete ${email}?\n\nThis ends any paid plan on Stripe now (no refund is issued), deletes the sign-in, and erases the account's outlets, rules, follows, deals, devices and alert history. It cannot be undone.`;
    if (!window.confirm(warning)) return;
    const typed = window.prompt("Type the account's email to confirm:");
    if (typed === null) return;
    if (typed.trim().toLowerCase() !== email.toLowerCase()) {
      toast("That is not this account's email — nothing was deleted.", "bad");
      return;
    }
    // Not shown as done until the server says so: this one cannot be rolled back.
    setState("busy");
    const r = await run({ action: "delete", userId, confirm: typed.trim() }, `Deleted ${email}`);
    setState(r.ok ? "gone" : "idle");
    // What is left for a person to do (analytics records, a refund): said once, where it cannot be missed.
    if (r.ok && Array.isArray(r.data.notes) && r.data.notes.length) window.alert(`Deleted ${email}.\n\n${r.data.notes.map((n) => `• ${String(n)}`).join("\n")}`);
  };

  if (state !== "idle") return <span className="text-xs text-ink-3">{state === "busy" ? "deleting…" : "deleted"}</span>;
  return (
    <button type="button" className="btn btn-sm btn-quiet !py-1 !text-bad" onClick={erase} title="Erase this account and its data (privacy request)">
      Delete account
    </button>
  );
}

/* ------------------------------------------------------------------ messages */

export function HandleControls({ kind, id, handled, outcome, canHide }: { kind: "contact" | "opt_out"; id: number; handled: boolean; outcome?: string | null; canHide?: boolean }) {
  const [done, setDone] = useState(handled);
  const [text, setText] = useState(outcome ?? "");
  const { run } = useAdminPost("/api/admin/messages");

  const act = async (action: "handle" | "reopen" | "hide_target") => {
    const prev = done;
    if (action === "hide_target" && !window.confirm("Hide this page (noindex already applies to creator pages)? It disappears from the public site at the next hourly publish.")) return;
    setDone(action !== "reopen");
    const body: Record<string, unknown> = { kind, id, action };
    if (action === "handle" && kind === "opt_out") body.outcome = text || "handled";
    const r = await run(body, action === "reopen" ? "Reopened" : action === "hide_target" ? "Page hidden and request closed" : "Marked handled");
    if (!r.ok) setDone(prev);
  };

  if (done) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-ok">{kind === "opt_out" && text ? text : "handled"}</span>
        <button type="button" className="btn btn-sm btn-quiet !py-1" onClick={() => act("reopen")}>
          Reopen
        </button>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {kind === "opt_out" && (
        <input className="input !w-44 !py-1 !text-xs" placeholder="Outcome (e.g. removed)" maxLength={200} value={text} onChange={(e) => setText(e.target.value)} />
      )}
      {canHide && (
        <button type="button" className="btn btn-sm btn-ink !py-1" onClick={() => act("hide_target")}>
          Hide page
        </button>
      )}
      <button type="button" className="btn btn-sm btn-ghost !py-1" onClick={() => act("handle")}>
        Mark handled
      </button>
    </div>
  );
}
