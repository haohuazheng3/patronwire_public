"use client";
/**
 * Inbox: every match, newest first — what happened, who, the public evidence, why it reached you — with seen / save /
 * dismiss (optimistic, rolled back with a toast when the server says no) and "Pitch this brand" (a deal in one tap).
 * Free plan: digest-bound matches stay locked for the feed delay; the lock says when, honestly.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { SOURCE_CADENCE } from "@/content/site";
import { EVENT_KINDS } from "@/lib/intel/taxonomy";
import type { DealView, InboxFilter, InboxItem, InboxPage } from "@/lib/alerts/types";
import { PendingLink } from "@/components/ui/PendingLink";
import { api } from "./api";
import { bandName, payModelName, platformName, relTime, shortDate, usd } from "./format";
import { CheckIcon, ExternalIcon, LockIcon, StarIcon, UndoIcon, XIcon } from "./icons";
import { applyAction, isUnseen, upsertItem, type InboxAction as Action } from "./inboxState";
import { useDash } from "./state";
import { useToast } from "./Toast";

const FILTERS: [InboxFilter, string][] = [["all", "All"], ["unseen", "Unseen"], ["saved", "Saved"], ["dismissed", "Dismissed"]];

export function Inbox() {
  const { data, setData, go, inbox, setInbox, focus, clearFocus } = useDash();
  const toast = useToast();
  const router = useRouter();
  const { filter, kind, page } = inbox;
  // The match a push or an email opened stays highlighted while this tab is open; the dashboard forgets it once seen.
  const [highlight] = useState<number | null>(focus);
  const [loading, setLoading] = useState(false);
  const [more, setMore] = useState(false);
  const [pitching, setPitching] = useState<ReadonlySet<number>>(() => new Set());
  const pitchingNow = useRef(new Set<number>());
  const loadSeq = useRef(0);

  const load = useCallback(async (f: InboxFilter, k: string) => {
    const mine = ++loadSeq.current;
    setLoading(true);
    const q = new URLSearchParams({ filter: f });
    if (k) q.set("kind", k);
    const r = await api<InboxPage>(`/api/matches?${q}`);
    if (mine !== loadSeq.current) return; // a newer filter was picked meanwhile
    setLoading(false);
    // Only the page of the filter still chosen (this tab may have been left and reopened, with another filter picked).
    if (r.ok) setInbox((v) => (v.filter === f && v.kind === k ? { ...v, page: r.data } : v));
    else toast(r.message, "error");
  }, [setInbox, toast]);

  const choose = (f: InboxFilter, k: string) => {
    if (f === filter && k === kind) return;
    setInbox((v) => ({ ...v, filter: f, kind: k }));
    void load(f, k);
  };

  const bumpUnseen = useCallback((delta: number) => setData((d) => ({ ...d, inbox: { ...d.inbox, unseen: Math.max(0, d.inbox.unseen + delta) } })), [setData]);

  // Every change is a functional update of the list as it is when it lands, so an Undo pressed later and a rollback
  // after a failed request touch only this item (inboxState.ts upsertItem).
  async function act(it: InboxItem, a: Action, quiet = false) {
    const now = new Date().toISOString();
    const next = applyAction(it, a, now);
    const delta = isUnseen(it) === isUnseen(next) ? 0 : isUnseen(next) ? 1 : -1;
    setInbox((v) => ({ ...v, page: upsertItem(v.page, next, v.filter, v.kind) }));
    if (delta) bumpUnseen(delta);
    const r = await api("/api/matches", "PATCH", { ids: [it.id], action: a });
    if (!r.ok) {
      setInbox((v) => ({ ...v, page: upsertItem(v.page, it, v.filter, v.kind) }));
      if (delta) bumpUnseen(-delta);
      toast(`${r.message} Your change was undone.`, "error");
      return;
    }
    if (quiet) return;
    if (a === "dismiss") toast("Dismissed.", "ok", { label: "Undo", run: () => void act(next, "restore") });
    if (a === "save") toast("Saved for later.");
  }

  // Opened from a push or an email: bring that match into view and mark it seen — once, not on every return to the tab.
  const focusDone = useRef<number | null>(null);
  useEffect(() => {
    if (!focus || focusDone.current === focus) return;
    focusDone.current = focus;
    clearFocus();
    const el = document.getElementById(`m-${focus}`);
    if (el) el.scrollIntoView({ block: "center", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    const it = page.items.find((x) => x.id === focus);
    if (it && !it.seenAt && !it.locked) void act(it, "seen", true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus]);

  async function allSeen() {
    const prevUnseen = data.inbox.unseen;
    const wereUnseen = new Set(page.items.filter((x) => !x.seenAt).map((x) => x.id));
    const now = new Date().toISOString();
    setInbox((v) => ({ ...v, page: { ...v.page, unseen: 0, items: v.page.items.map((x) => ({ ...x, seenAt: x.seenAt ?? now })) } }));
    setData((d) => ({ ...d, inbox: { ...d.inbox, unseen: 0 } }));
    const r = await api("/api/matches", "PATCH", { action: "all_seen" });
    if (!r.ok) {
      setInbox((v) => ({ ...v, page: { ...v.page, unseen: prevUnseen, items: v.page.items.map((x) => (wereUnseen.has(x.id) ? { ...x, seenAt: null } : x)) } }));
      setData((d) => ({ ...d, inbox: { ...d.inbox, unseen: prevUnseen } }));
      toast(r.message, "error");
    }
  }

  // "Pitch this brand": the button shows it is working at once, and a second tap while it works does nothing (the
  // server also keeps one deal per match: api/deals).
  async function pitch(it: InboxItem) {
    if (!it.event || pitchingNow.current.has(it.id)) return;
    pitchingNow.current.add(it.id);
    setPitching(new Set(pitchingNow.current));
    const r = await api<{ deal: DealView; existing?: boolean }>("/api/deals", "POST", { brandName: it.event.brand.name, matchId: it.id });
    pitchingNow.current.delete(it.id);
    setPitching(new Set(pitchingNow.current));
    if (!r.ok) {
      toast(r.message, "error", r.status === 402 ? { label: "Upgrade", run: () => router.push("/pricing?from=deals") } : undefined);
      return;
    }
    const deal = r.data.deal;
    setData((d) => {
      const known = d.deals.some((x) => x.id === deal.id);
      return { ...d, deals: known ? d.deals : [deal, ...d.deals], plan: r.data.existing || known ? d.plan : { ...d.plan, usage: { ...d.plan.usage, deals: d.plan.usage.deals + 1 } } };
    });
    toast(r.data.existing ? `${deal.brandName} is already in your deals.` : `${deal.brandName} added to your deals.`, "ok", { label: "Open", run: () => go("deals") });
  }

  async function loadMore() {
    if (!page.nextCursor) return;
    setMore(true);
    const q = new URLSearchParams({ filter, cursor: String(page.nextCursor) });
    if (kind) q.set("kind", kind);
    const r = await api<InboxPage>(`/api/matches?${q}`);
    setMore(false);
    if (r.ok) setInbox((v) => (v.filter !== filter || v.kind !== kind ? v : { ...v, page: { ...r.data, items: [...v.page.items, ...r.data.items.filter((x) => !v.page.items.some((y) => y.id === x.id))] } }));
    else toast(r.message, "error");
  }

  const kinds = EVENT_KINDS.filter((k) => k.minPlan === "free" || data.plan.id !== "free");

  return (
    <div className="grid gap-4">
      <div className="pane flex flex-wrap items-center justify-between gap-3 p-3 sm:p-4">
        <div className="flex flex-wrap gap-2" role="group" aria-label="Show">
          {FILTERS.map(([f, label]) => (
            <button key={f} type="button" className="chip" aria-pressed={filter === f} onClick={() => choose(f, kind)}>
              {label}
              {f === "unseen" && data.inbox.unseen > 0 && <span className="num text-xs opacity-70">{data.inbox.unseen}</span>}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="sr-only" htmlFor="inbox-kind">Alert type</label>
          <select id="inbox-kind" className="select w-auto py-2 text-sm" value={kind} onChange={(e) => choose(filter, e.target.value)}>
            <option value="">All alert types</option>
            {kinds.map((k) => <option key={k.id} value={k.id}>{k.name}</option>)}
          </select>
          {data.inbox.unseen > 0 && <button type="button" className="btn btn-quiet btn-sm" onClick={() => void allSeen()}>Mark all seen</button>}
        </div>
      </div>

      {loading ? (
        <InboxSkeleton />
      ) : page.items.length === 0 ? (
        <Empty filter={filter} hasRules={data.rules.length > 0 || data.follows.length > 0} onRules={() => go("rules")} />
      ) : (
        <ul className="grid gap-3">
          {page.items.map((it) => (
            <MatchCard key={it.id} it={it} focused={it.id === highlight} pitching={pitching.has(it.id)} onAct={(a) => void act(it, a)} onPitch={() => void pitch(it)} />
          ))}
        </ul>
      )}

      {page.nextCursor && !loading && (
        <div className="flex justify-center">
          <button type="button" className="btn btn-ghost" disabled={more} onClick={() => void loadMore()}>{more && <span className="spinner" aria-hidden />}Load more</button>
        </div>
      )}
    </div>
  );
}

function MatchCard({ it, focused, pitching, onAct, onPitch }: { it: InboxItem; focused: boolean; pitching: boolean; onAct: (a: Action) => void; onPitch: () => void }) {
  const unseen = !it.seenAt && !it.dismissedAt;
  if (it.locked || !it.event) {
    return (
      <li id={`m-${it.id}`} className="card scroll-mt-28 p-4 sm:p-5">
        <div className="flex items-start gap-3">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-md bg-fill-2 text-ink-3"><LockIcon /></span>
          <div className="min-w-0 flex-1">
            <div className="eyebrow">{it.kindName}</div>
            <p className="mt-1 font-semibold">{it.locked ? "A new match for your alerts" : "This match is no longer available"}</p>
            <p className="mt-1 text-sm text-ink-2">
              {it.locked
                ? <>On the Free plan it unlocks {it.unlocksAt ? <b className="num">{shortDate(it.unlocksAt)}</b> : "in a few days"}. <PendingLink href="/pricing?from=inbox" className="font-medium text-accent-text underline underline-offset-4">Upgrade to see it now</PendingLink>.</>
                : "It was retracted, or the brand, creator or source was taken down, after we found it."}
            </p>
          </div>
          <span className="shrink-0 text-xs text-ink-3">{relTime(it.createdAt)}</span>
        </div>
      </li>
    );
  }
  const e = it.event;
  const meta = e.creator
    ? [e.creator.title, platformName(e.creator.platform), bandName(e.creator.audienceBand)]
    : [e.program?.title ?? null, payModelName(e.payModel), e.payoutUsd != null ? usd(e.payoutUsd) : null, platformName(e.platform)];
  const apply = e.program ? e.program.applyUrl ?? e.program.url : null;
  return (
    <li id={`m-${it.id}`} className={`card scroll-mt-28 p-4 transition-shadow sm:p-5 ${focused ? "ring-2 ring-ink/30" : ""} ${it.dismissedAt ? "opacity-70" : ""}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            {unseen && <span className="dot bg-ink" aria-label="New" />}
            <span className="eyebrow">{e.kindName}</span>
            {e.inferred && <span className="chip chip-static px-2 py-0.5 text-[11px]" title="Below our public confidence threshold: inferred from links or codes, not a disclosure">Inferred</span>}
            {it.mode === "instant" && it.state !== "pending" && <span className="text-xs text-ink-3">· sent instantly</span>}
          </div>
          <h3 className="mt-1.5 text-[1.05rem] font-semibold leading-snug">
            <PendingLink href={`/brands/${encodeURIComponent(e.brand.slug)}`} className="hover:underline hover:underline-offset-4">{e.title}</PendingLink>
          </h3>
          <p className="mt-0.5 text-sm text-ink-3">{meta.filter(Boolean).join(" · ") || e.brand.domain}</p>
        </div>
        <span className="shrink-0 text-xs text-ink-3" title={new Date(it.createdAt).toLocaleString()}>{relTime(it.createdAt)}</span>
      </div>
      <p className="mt-2 text-sm text-ink-2">{it.reason}</p>
      {e.evidence && <blockquote className="mt-3 border-l-2 border-line-2 pl-3 text-sm text-ink-3 wrap-anywhere">“{e.evidence}”</blockquote>}
      <div className="mt-4 flex flex-wrap items-center gap-2">
        {e.evidenceUrl && (
          <a href={e.evidenceUrl} target="_blank" rel="noopener noreferrer nofollow" className="btn btn-ghost btn-sm" onClick={() => !it.seenAt && onAct("seen")}>
            Evidence <ExternalIcon className="h-3.5 w-3.5" />
          </a>
        )}
        {apply && (
          <a href={apply} target="_blank" rel="noopener noreferrer nofollow" className="btn btn-ghost btn-sm">
            Apply <ExternalIcon className="h-3.5 w-3.5" />
          </a>
        )}
        <button type="button" className="btn btn-ghost btn-sm" onClick={onPitch} disabled={pitching} aria-busy={pitching} data-pending={pitching ? "true" : undefined}>Pitch this brand</button>
        <span className="ms-auto flex items-center gap-1">
          {unseen ? (
            <button type="button" className="btn btn-quiet btn-sm px-2.5" onClick={() => onAct("seen")} aria-label="Mark seen" title="Mark seen"><CheckIcon className="h-4 w-4" /></button>
          ) : null}
          <button type="button" className="btn btn-quiet btn-sm px-2.5" aria-pressed={Boolean(it.savedAt)} onClick={() => onAct(it.savedAt ? "unsave" : "save")} aria-label={it.savedAt ? "Unsave" : "Save"} title={it.savedAt ? "Saved" : "Save"}>
            <StarIcon filled={Boolean(it.savedAt)} />
          </button>
          {it.dismissedAt ? (
            <button type="button" className="btn btn-quiet btn-sm px-2.5" onClick={() => onAct("restore")} aria-label="Restore" title="Restore"><UndoIcon className="h-4 w-4" /></button>
          ) : (
            <button type="button" className="btn btn-quiet btn-sm px-2.5" onClick={() => onAct("dismiss")} aria-label="Dismiss" title="Dismiss"><XIcon className="h-4 w-4" /></button>
          )}
        </span>
      </div>
    </li>
  );
}

function Empty({ filter, hasRules, onRules }: { filter: InboxFilter; hasRules: boolean; onRules: () => void }) {
  if (filter !== "all") {
    const text = filter === "unseen" ? "You're all caught up." : filter === "saved" ? "Nothing saved yet. Tap the star on a match to keep it here." : "Nothing dismissed.";
    return <div className="pane p-8 text-center text-ink-2">{text}</div>;
  }
  return (
    <div className="pane pane-xl p-8 text-center sm:p-12">
      <h2 className="h2">No matches yet</h2>
      <p className="mx-auto mt-3 max-w-md text-ink-2">
        {hasRules
          ? `Your rules and follows are set. Matches appear here as soon as we find a sponsorship, program or campaign that fits. ${SOURCE_CADENCE}`
          : "Tell PatronWire what to watch for: a niche, a platform, a kind of brand move, or a brand you want to pitch."}
      </p>
      <button type="button" className="btn btn-primary mt-6" onClick={onRules}>{hasRules ? "Review your rules" : "Create an alert rule"}</button>
    </div>
  );
}

export function InboxSkeleton() {
  return (
    <ul className="grid gap-3" aria-busy="true" aria-label="Loading matches">
      {[0, 1, 2].map((i) => (
        <li key={i} className="card p-4 sm:p-5">
          <div className="skeleton h-3 w-28" />
          <div className="skeleton mt-3 h-5 w-3/4" />
          <div className="skeleton mt-2 h-3.5 w-1/2" />
          <div className="skeleton mt-4 h-3.5 w-2/3" />
          <div className="mt-4 flex gap-2"><div className="skeleton h-8 w-24 rounded-full" /><div className="skeleton h-8 w-32 rounded-full" /></div>
        </li>
      ))}
    </ul>
  );
}
