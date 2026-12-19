"use client";
/**
 * Deal tracker: the member's own pipeline, to contact → contacted → replied → negotiating → signed → paid (or lost).
 * Moving a deal is one tap and optimistic. Totals are sums of the member's own numbers, nothing else.
 */
import { useState } from "react";
import { PLATFORMS } from "@/lib/intel/taxonomy";
import { PLANS } from "@/lib/plans";
import { DEAL_STAGES, DEAL_STAGE_NAME, DELIVERABLES, DELIVERABLE_NAME, type DealStage, type DealView, type Deliverable } from "@/lib/alerts/types";
import { PendingLink } from "@/components/ui/PendingLink";
import { api } from "./api";
import { limitText, money, platformName, relTime } from "./format";
import { PlusIcon } from "./icons";
import { useDash } from "./state";
import { useToast } from "./Toast";

const OPEN_STAGES: DealStage[] = ["to_contact", "contacted", "replied", "negotiating"];

interface Draft { brandName: string; amount: string; deliverable: Deliverable | ""; platform: string; notes: string; contactUrl: string; stage: DealStage }
const EMPTY: Draft = { brandName: "", amount: "", deliverable: "", platform: "", notes: "", contactUrl: "", stage: "to_contact" };

function toCents(s: string): number | null {
  const n = Number(s.replace(/[^0-9.]/g, ""));
  return s.trim() === "" || !Number.isFinite(n) ? null : Math.round(n * 100);
}

function draftOf(d: DealView): Draft {
  return {
    brandName: d.brandName,
    amount: d.amountCents != null ? String(d.amountCents / 100) : "",
    deliverable: d.deliverable ?? "",
    platform: d.platform ?? "",
    notes: d.notes ?? "",
    contactUrl: d.contactUrl ?? "",
    stage: d.stage,
  };
}

function bodyOf(d: Draft) {
  return {
    brandName: d.brandName.trim(),
    amountCents: toCents(d.amount),
    deliverable: d.deliverable || null,
    platform: d.platform || null,
    notes: d.notes.trim() || null,
    contactUrl: d.contactUrl.trim() || null,
    stage: d.stage,
  };
}

export function Deals() {
  const { data, setData } = useDash();
  const toast = useToast();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [showClosed, setShowClosed] = useState(true);
  const limit = data.plan.limits.deals;
  const used = data.deals.length;
  const full = limit != null && used >= limit;
  const deals = data.deals;

  const setDeals = (fn: (ds: DealView[]) => DealView[]) =>
    setData((d) => {
      const next = fn(d.deals);
      return { ...d, deals: next, plan: { ...d.plan, usage: { ...d.plan.usage, deals: next.length } } };
    });

  async function move(deal: DealView, stage: DealStage) {
    if (deal.stage === stage) return;
    const before = deal;
    setDeals((ds) => ds.map((x) => (x.id === deal.id ? { ...x, stage, updatedAt: new Date().toISOString() } : x)));
    const r = await api<{ deal: DealView }>(`/api/deals/${encodeURIComponent(deal.id)}`, "PATCH", { stage });
    if (!r.ok) {
      setDeals((ds) => ds.map((x) => (x.id === deal.id ? before : x)));
      toast(`${r.message} The deal stayed in ${DEAL_STAGE_NAME[before.stage]}.`, "error");
      return;
    }
    setDeals((ds) => ds.map((x) => (x.id === deal.id ? r.data.deal : x)));
    if (stage === "signed") toast(`Signed with ${deal.brandName}. Nice.`);
  }

  async function remove(deal: DealView) {
    const before = deals;
    setDeals((ds) => ds.filter((x) => x.id !== deal.id));
    const r = await api(`/api/deals/${encodeURIComponent(deal.id)}`, "DELETE");
    if (!r.ok) {
      setDeals(() => before);
      toast(`${r.message} The deal was not deleted.`, "error");
    } else toast(`Deleted ${deal.brandName}.`);
  }

  const won = deals.filter((d) => d.stage === "signed" || d.stage === "paid");
  const paid = deals.filter((d) => d.stage === "paid");
  const sum = (ds: DealView[]) => ds.reduce((s, d) => s + (d.currency === "USD" ? d.amountCents ?? 0 : 0), 0);
  const open = deals.filter((d) => OPEN_STAGES.includes(d.stage));
  const closed = deals.filter((d) => !OPEN_STAGES.includes(d.stage));

  return (
    <div className="grid gap-4">
      <div className="pane flex flex-wrap items-center justify-between gap-3 p-4 sm:p-5">
        <div>
          <h2 className="h3">Deals</h2>
          <p className="mt-0.5 text-sm text-ink-3">
            <span className="num">{limitText(used, limit)}</span> deals on {PLANS[data.plan.id].name}
            {full && <> · <PendingLink href="/pricing?from=deals" className="font-medium text-accent-text underline underline-offset-4">Upgrade for more</PendingLink></>}
          </p>
        </div>
        <button type="button" className="btn btn-primary" disabled={full || adding} onClick={() => setAdding(true)}><PlusIcon className="h-4 w-4" />Add deal</button>
      </div>

      {deals.length > 0 && (
        <div className="grid grid-cols-3 gap-3">
          <Stat label="Open" value={String(open.length)} />
          <Stat label="Signed + paid" value={money(sum(won)) || "$0"} />
          <Stat label="Paid" value={money(sum(paid)) || "$0"} />
        </div>
      )}

      {adding && (
        <DealForm
          initial={EMPTY}
          submitLabel="Add deal"
          onCancel={() => setAdding(false)}
          onSubmit={async (draft) => {
            const r = await api<{ deal: DealView }>("/api/deals", "POST", bodyOf(draft));
            if (!r.ok) return r.message;
            setDeals((ds) => [r.data.deal, ...ds]);
            setAdding(false);
            toast(`${r.data.deal.brandName} added.`);
            return null;
          }}
        />
      )}

      {deals.length === 0 && !adding ? (
        <div className="pane pane-xl p-8 text-center sm:p-10">
          <h3 className="h2">No deals yet</h3>
          <p className="mx-auto mt-3 max-w-md text-ink-2">Track every brand you pitch, from first email to paid invoice. Tap <b>Pitch this brand</b> on any match in your inbox, or add one by hand.</p>
        </div>
      ) : (
        <>
          <section aria-label="Open deals" className="grid gap-3 lg:grid-cols-4">
            {OPEN_STAGES.map((stage) => {
              const list = deals.filter((d) => d.stage === stage);
              return (
                <div key={stage} className="pane-2 p-3">
                  <h3 className="flex items-center justify-between px-1 text-sm font-semibold">
                    {DEAL_STAGE_NAME[stage]}
                    <span className="num text-xs text-ink-3">{list.length}</span>
                  </h3>
                  <ul className="mt-2 grid gap-2">
                    {list.length === 0 && <li className="rounded-md border border-dashed border-line-2 px-3 py-4 text-center text-xs text-ink-3">Empty</li>}
                    {list.map((d) => (
                      <DealCard key={d.id} d={d} editing={editing === d.id} onEdit={() => setEditing(d.id)} onDone={() => setEditing(null)} onMove={(s) => void move(d, s)} onRemove={() => void remove(d)} setDeals={setDeals} />
                    ))}
                  </ul>
                </div>
              );
            })}
          </section>
          {closed.length > 0 && (
            <section className="pane p-4 sm:p-5">
              <button type="button" className="flex w-full items-center justify-between text-start" aria-expanded={showClosed} onClick={() => setShowClosed(!showClosed)}>
                <h3 className="h3">Closed <span className="num text-sm text-ink-3">{closed.length}</span></h3>
                <span className="text-sm text-ink-3">{showClosed ? "Hide" : "Show"}</span>
              </button>
              {showClosed && (
                <ul className="mt-3 grid gap-2 md:grid-cols-2 xl:grid-cols-3">
                  {closed.map((d) => (
                    <DealCard key={d.id} d={d} editing={editing === d.id} onEdit={() => setEditing(d.id)} onDone={() => setEditing(null)} onMove={(s) => void move(d, s)} onRemove={() => void remove(d)} setDeals={setDeals} />
                  ))}
                </ul>
              )}
            </section>
          )}
        </>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="pane-2 px-4 py-3">
      <div className="eyebrow">{label}</div>
      <div className="num mt-1 text-lg font-semibold sm:text-xl">{value}</div>
    </div>
  );
}

function DealCard({ d, editing, onEdit, onDone, onMove, onRemove, setDeals }: {
  d: DealView; editing: boolean; onEdit: () => void; onDone: () => void; onMove: (s: DealStage) => void; onRemove: () => void;
  setDeals: (fn: (ds: DealView[]) => DealView[]) => void;
}) {
  const toast = useToast();
  const [confirm, setConfirm] = useState(false);
  if (editing) {
    return (
      <li>
        <DealForm
          initial={draftOf(d)}
          submitLabel="Save"
          compact
          onCancel={onDone}
          onSubmit={async (draft) => {
            const r = await api<{ deal: DealView }>(`/api/deals/${encodeURIComponent(d.id)}`, "PATCH", bodyOf(draft));
            if (!r.ok) return r.message;
            setDeals((ds) => ds.map((x) => (x.id === d.id ? r.data.deal : x)));
            onDone();
            toast("Deal saved.");
            return null;
          }}
        />
      </li>
    );
  }
  return (
    <li className="card p-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          {d.brandSlug ? (
            <PendingLink href={`/brands/${encodeURIComponent(d.brandSlug)}`} className="font-semibold hover:underline hover:underline-offset-4">{d.brandName}</PendingLink>
          ) : <span className="font-semibold">{d.brandName}</span>}
          <div className="mt-0.5 text-xs text-ink-3">
            {[d.deliverable ? DELIVERABLE_NAME[d.deliverable] : null, platformName(d.platform)].filter(Boolean).join(" · ") || "No details yet"}
          </div>
        </div>
        {d.amountCents != null && <span className="num shrink-0 text-sm font-semibold">{money(d.amountCents, d.currency)}</span>}
      </div>
      {d.notes && <p className="mt-2 line-clamp-3 whitespace-pre-line text-xs text-ink-2">{d.notes}</p>}
      <div className="mt-3 flex flex-wrap items-center gap-1.5">
        <label className="sr-only" htmlFor={`stage-${d.id}`}>Stage</label>
        <select id={`stage-${d.id}`} className="select w-auto py-1.5 text-xs" value={d.stage} onChange={(e) => onMove(e.target.value as DealStage)}>
          {DEAL_STAGES.map((s) => <option key={s} value={s}>{DEAL_STAGE_NAME[s]}</option>)}
        </select>
        <button type="button" className="btn btn-quiet btn-sm px-2.5 text-xs" onClick={onEdit}>Edit</button>
        {confirm ? (
          <>
            <button type="button" className="btn btn-sm bg-bad px-2.5 text-xs text-white" onClick={onRemove}>Delete</button>
            <button type="button" className="btn btn-quiet btn-sm px-2.5 text-xs" onClick={() => setConfirm(false)}>Keep</button>
          </>
        ) : (
          <button type="button" className="btn btn-quiet btn-sm px-2.5 text-xs text-bad" onClick={() => setConfirm(true)}>Delete</button>
        )}
        <span className="ms-auto text-[11px] text-ink-3">{relTime(d.updatedAt)}</span>
      </div>
    </li>
  );
}

function DealForm({ initial, submitLabel, compact = false, onCancel, onSubmit }: {
  initial: Draft; submitLabel: string; compact?: boolean; onCancel: () => void; onSubmit: (d: Draft) => Promise<string | null>;
}) {
  const [d, setD] = useState<Draft>(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = (k: string) => `deal-${k}-${initial.brandName || "new"}`;
  return (
    <form
      className={compact ? "card grid gap-3 p-3" : "pane grid gap-4 p-4 sm:p-6"}
      onSubmit={async (e) => {
        e.preventDefault();
        if (!d.brandName.trim()) return setError("Add the brand's name.");
        setBusy(true);
        setError(await onSubmit(d));
        setBusy(false);
      }}
    >
      {!compact && <h3 className="h3">New deal</h3>}
      <div className={compact ? "grid gap-3" : "grid gap-4 md:grid-cols-2"}>
        <div>
          <label className="label" htmlFor={id("brand")}>Brand</label>
          <input id={id("brand")} className="input" maxLength={120} required value={d.brandName} onChange={(e) => setD({ ...d, brandName: e.target.value })} />
        </div>
        <div>
          <label className="label" htmlFor={id("amount")}>Amount (USD)</label>
          <input id={id("amount")} className="input num" inputMode="decimal" placeholder="e.g. 750" value={d.amount} onChange={(e) => setD({ ...d, amount: e.target.value })} />
        </div>
        <div>
          <label className="label" htmlFor={id("deliverable")}>Deliverable</label>
          <select id={id("deliverable")} className="select" value={d.deliverable} onChange={(e) => setD({ ...d, deliverable: e.target.value as Deliverable | "" })}>
            <option value="">—</option>
            {DELIVERABLES.map((x) => <option key={x} value={x}>{DELIVERABLE_NAME[x]}</option>)}
          </select>
        </div>
        <div>
          <label className="label" htmlFor={id("platform")}>Platform</label>
          <select id={id("platform")} className="select" value={d.platform} onChange={(e) => setD({ ...d, platform: e.target.value })}>
            <option value="">—</option>
            {PLATFORMS.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </div>
        {!compact && (
          <div>
            <label className="label" htmlFor={id("stage")}>Stage</label>
            <select id={id("stage")} className="select" value={d.stage} onChange={(e) => setD({ ...d, stage: e.target.value as DealStage })}>
              {DEAL_STAGES.map((s) => <option key={s} value={s}>{DEAL_STAGE_NAME[s]}</option>)}
            </select>
          </div>
        )}
        <div>
          <label className="label" htmlFor={id("contact")}>Partnership page or email link</label>
          <input id={id("contact")} className="input" maxLength={500} placeholder="https://… or mailto:partnerships@…" value={d.contactUrl} onChange={(e) => setD({ ...d, contactUrl: e.target.value })} />
        </div>
      </div>
      <div>
        <label className="label" htmlFor={id("notes")}>Notes</label>
        <textarea id={id("notes")} className="textarea min-h-[5rem]" maxLength={2000} value={d.notes} onChange={(e) => setD({ ...d, notes: e.target.value })} />
      </div>
      {error && <p role="alert" className="text-sm text-bad">{error}</p>}
      <div className="flex gap-2">
        <button type="submit" className={`btn ${compact ? "btn-ink btn-sm" : "btn-primary"}`} disabled={busy}>{busy && <span className="spinner" aria-hidden />}{submitLabel}</button>
        <button type="button" className={`btn btn-quiet ${compact ? "btn-sm" : ""}`} onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}
