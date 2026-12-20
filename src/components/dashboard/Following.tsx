"use client";
/**
 * Following: the brands and creators the member watches (every event about them is a match), with unfollow
 * (optimistic) and a brand search to add more (GET /api/brands/search, the public read model — never the database).
 * Under the brands: CSV export of the followed brands or of a niche's directory (Pro and Studio; a monthly count).
 */
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { CATEGORIES } from "@/lib/intel/taxonomy";
import { PLANS } from "@/lib/plans";
import type { DashboardData, FollowView } from "@/lib/alerts/types";
import { PendingLink } from "@/components/ui/PendingLink";
import { track } from "@/lib/track";
import { api, exportPlan } from "./api";
import { downloadExport } from "./exportDownload";
import { limitText } from "./format";
import { LockIcon } from "./icons";
import { useDash } from "./state";
import { useToast } from "./Toast";

interface SearchResult { slug: string; name: string; domain: string; categories?: string[]; sponsorships90d?: number }
interface Target { targetType: "brand" | "creator"; slug: string; name: string; sub: string }

const same = (a: { targetType: string; slug: string }, b: { targetType: string; slug: string }) => a.targetType === b.targetType && a.slug === b.slug;

function withFollows(d: DashboardData, follows: FollowView[]): DashboardData {
  return {
    ...d,
    follows,
    plan: { ...d.plan, usage: { ...d.plan.usage, brandFollows: follows.filter((x) => x.targetType === "brand").length, creatorFollows: follows.filter((x) => x.targetType === "creator").length } },
  };
}
type SearchState = { kind: "idle" } | { kind: "loading" } | { kind: "done"; results: SearchResult[] } | { kind: "unavailable" };

export function Following() {
  const { data, setData } = useDash();
  const toast = useToast();
  const router = useRouter();
  const brands = data.follows.filter((f) => f.targetType === "brand");
  const creators = data.follows.filter((f) => f.targetType === "creator");
  const lim = data.plan.limits;
  const planName = PLANS[data.plan.id].name;
  // The follows as they are now, for an Undo pressed seconds after the toast was drawn (its closure is older).
  const current = useRef(data.follows);
  useEffect(() => {
    current.current = data.follows;
  }, [data.follows]);

  // Optimistic changes and their rollbacks are functional updates of the list as it is when they land, and touch only
  // the one target.
  async function unfollow(f: FollowView) {
    setData((d) => withFollows(d, d.follows.filter((x) => !same(x, f))));
    const r = await api("/api/follows", "DELETE", { targetType: f.targetType, slug: f.slug });
    if (!r.ok) {
      setData((d) => (d.follows.some((x) => same(x, f)) ? d : withFollows(d, [...d.follows, f].sort((a, b) => a.createdAt.localeCompare(b.createdAt)))));
      toast(`${r.message} Still following ${f.name}.`, "error");
      return;
    }
    toast(`Unfollowed ${f.name}.`, "ok", { label: "Undo", run: () => void follow({ targetType: f.targetType, slug: f.slug, name: f.name, sub: f.sub }, f) });
  }

  async function follow(t: Target, restore?: FollowView) {
    if (current.current.some((x) => same(x, t))) return;
    const temp: FollowView = restore ?? { targetType: t.targetType, id: -Date.now(), slug: t.slug, name: t.name, sub: t.sub, effective: true, removed: false, createdAt: new Date().toISOString() };
    setData((d) => (d.follows.some((x) => same(x, t)) ? d : withFollows(d, [...d.follows, temp])));
    const r = await api<{ used: number; limit: number }>("/api/follows", "POST", { targetType: t.targetType, slug: t.slug });
    if (!r.ok) {
      setData((d) => withFollows(d, d.follows.filter((x) => !same(x, t))));
      toast(r.message, "error", r.status === 402 ? { label: "Upgrade", run: () => router.push("/pricing?from=follow") } : undefined);
      return;
    }
    // The real id and order come from the server.
    const list = await api<{ follows: FollowView[] }>("/api/follows");
    if (list.ok) setData((d) => withFollows(d, list.data.follows));
    if (!restore) {
      track("follow_added", { targetType: t.targetType, from: "dashboard" });
      toast(`Following ${t.name}. Every new sponsorship or program from them will reach you.`);
    }
  }

  return (
    <div className="grid gap-4">
      <div className="pane p-4 sm:p-6">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="h3">Brands</h2>
          <span className="text-sm text-ink-3"><span className="num">{limitText(brands.length, lim.brandFollows)}</span> on {planName}</span>
        </div>
        <BrandSearch following={new Set(brands.map((b) => b.slug))} full={lim.brandFollows != null && brands.length >= lim.brandFollows} onFollow={(b) => void follow({ targetType: "brand", slug: b.slug, name: b.name, sub: b.domain })} />
        <FollowList items={brands} empty="You don't follow any brands yet. Search above, or tap Follow on any brand page." onUnfollow={(f) => void unfollow(f)} planName={planName} />
        <ExportCsv followedBrands={brands.filter((b) => !b.removed).length} />
      </div>
      <div className="pane p-4 sm:p-6">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="h3">Creators</h2>
          <span className="text-sm text-ink-3"><span className="num">{limitText(creators.length, lim.creatorFollows)}</span> on {planName}</span>
        </div>
        <p className="mt-1 text-sm text-ink-2">Follow a creator from their page to hear about every new sponsor they take on. Creators are linked from every brand page. <PendingLink href="/brands" className="underline underline-offset-4">Browse brands</PendingLink></p>
        <FollowList items={creators} empty="You don't follow any creators yet." onUnfollow={(f) => void unfollow(f)} planName={planName} />
      </div>
    </div>
  );
}

function FollowList({ items, empty, onUnfollow, planName }: { items: FollowView[]; empty: string; onUnfollow: (f: FollowView) => void; planName: string }) {
  if (items.length === 0) return <p className="mt-4 text-sm text-ink-3">{empty}</p>;
  return (
    <ul className="mt-4 divide-y divide-line">
      {items.map((f) => (
        <li key={`${f.targetType}:${f.id}`} className="flex items-center justify-between gap-3 py-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              {f.removed ? <span className="font-medium text-ink-3">{f.name}</span> : (
                <PendingLink href={`/${f.targetType === "brand" ? "brands" : "creators"}/${encodeURIComponent(f.slug)}`} className="font-medium hover:underline hover:underline-offset-4">{f.name}</PendingLink>
              )}
              {!f.effective && !f.removed && <span className="chip chip-static px-2 py-0.5 text-[11px] text-warn" title="Over your plan's follow limit: the oldest follows stay on">Paused on {planName}</span>}
            </div>
            <p className="truncate text-xs text-ink-3">{f.sub}</p>
          </div>
          <button type="button" className="btn btn-quiet btn-sm shrink-0" onClick={() => onUnfollow(f)}>Unfollow</button>
        </li>
      ))}
    </ul>
  );
}

function BrandSearch({ following, full, onFollow }: { following: Set<string>; full: boolean; onFollow: (b: SearchResult) => void }) {
  const [q, setQ] = useState("");
  const [state, setState] = useState<SearchState>({ kind: "idle" });
  const seq = useRef(0);

  useEffect(() => {
    const term = q.trim();
    const mine = ++seq.current;
    if (term.length < 2) return;
    const t = window.setTimeout(async () => {
      setState({ kind: "loading" });
      try {
        const res = await fetch(`/api/brands/search?q=${encodeURIComponent(term)}&limit=8`);
        if (mine !== seq.current) return;
        if (!res.ok) return setState({ kind: "unavailable" });
        const j = (await res.json()) as { results?: SearchResult[] };
        setState({ kind: "done", results: Array.isArray(j.results) ? j.results : [] });
      } catch {
        if (mine === seq.current) setState({ kind: "unavailable" });
      }
    }, 250);
    return () => window.clearTimeout(t);
  }, [q]);

  const term = q.trim();
  const shown: SearchState = term.length < 2 ? { kind: "idle" } : state;
  return (
    <div className="mt-4">
      <label className="sr-only" htmlFor="brand-search">Search brands</label>
      <input id="brand-search" className="input" type="search" autoComplete="off" placeholder="Search brands by name or website" value={q} onChange={(e) => setQ(e.target.value)} />
      {shown.kind === "loading" && (
        <div className="mt-3 grid gap-2" aria-busy="true">
          {[0, 1, 2].map((i) => <div key={i} className="skeleton h-12 rounded-md" />)}
        </div>
      )}
      {shown.kind === "unavailable" && <p className="mt-3 text-sm text-ink-3">Brand search isn&apos;t available right now. You can follow a brand from its page instead.</p>}
      {shown.kind === "done" && shown.results.length === 0 && <p className="mt-3 text-sm text-ink-3">No brands match “{term}” yet. We add brands as we find them sponsoring creators.</p>}
      {shown.kind === "done" && shown.results.length > 0 && (
        <ul className="mt-3 grid gap-2">
          {shown.results.map((b) => {
            const on = following.has(b.slug);
            return (
              <li key={b.slug} className="pane-2 flex items-center justify-between gap-3 px-3 py-2.5">
                <div className="min-w-0">
                  <div className="truncate font-medium">{b.name}</div>
                  <div className="truncate text-xs text-ink-3">
                    {b.domain}
                    {typeof b.sponsorships90d === "number" && <> · <span className="num">{b.sponsorships90d}</span> sponsorships in 90 days</>}
                  </div>
                </div>
                <button type="button" className={`btn btn-sm shrink-0 ${on ? "btn-quiet" : "btn-ink"}`} disabled={on || full} onClick={() => onFollow(b)} title={full && !on ? "You've reached your plan's follow limit" : undefined}>
                  {on ? "Following" : "Follow"}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {full && <p className="mt-2 text-xs text-ink-3">You&apos;ve reached your plan&apos;s brand limit. <PendingLink href="/pricing?from=follow" className="underline underline-offset-4">Upgrade to follow more</PendingLink>.</p>}
    </div>
  );
}

/**
 * CSV export. On a plan without exports this is a locked line naming the plan that has them, never a button that
 * fails. Pressing Export shows progress and takes one export off the count at once; a refusal or a failed download
 * puts the count back and says why. The same list downloaded again on the same day is free (the server decides;
 * the count shown afterwards is the server's).
 */
function ExportCsv({ followedBrands }: { followedBrands: number }) {
  const { data, setData } = useDash();
  const toast = useToast();
  const router = useRouter();
  const [list, setList] = useState("following");
  const [busy, setBusy] = useState(false);
  // `?? 0`: a page loaded just before a deploy may hold a plan without these fields; it then shows the locked line.
  const limit = data.plan.limits.exports ?? 0;
  const used = data.plan.usage.exports ?? 0;
  const left = Math.max(0, limit - used);
  const planName = PLANS[data.plan.id].name;

  if (limit <= 0) {
    const first = exportPlan();
    return (
      <p className="mt-5 flex items-start gap-2 border-t border-line pt-4 text-sm text-ink-2">
        <LockIcon className="mt-0.5 h-4 w-4 shrink-0 text-ink-3" />
        <span>
          CSV export of the brands you follow, or of a whole niche, {first ? <>comes with {PLANS[first].name} (<span className="num">{PLANS[first].limits.exportsPerMonth}</span> a month)</> : "is not part of your plan"}. You&apos;re on {planName}.{" "}
          <PendingLink href="/pricing?from=export" className="font-medium text-accent-text underline underline-offset-4">Compare plans</PendingLink>
        </span>
      </p>
    );
  }

  const nothing = list === "following" && followedBrands === 0;
  const setUsed = (n: number) => setData((d) => ({ ...d, plan: { ...d.plan, usage: { ...d.plan.usage, exports: n } } }));

  async function run() {
    if (busy || left <= 0 || nothing) return;
    const before = used;
    setBusy(true);
    setUsed(before + 1);
    const query = list === "following" ? "list=following" : `list=category&category=${encodeURIComponent(list)}`;
    const res = await downloadExport(query);
    setBusy(false);
    if (!res.ok) {
      setUsed(before);
      toast(`${res.message} No export was used.`, "error", res.status === 402 ? { label: "Upgrade", run: () => router.push("/pricing?from=export") } : undefined);
      return;
    }
    setUsed(res.used ?? before + 1);
    track("csv_exported", { list: list === "following" ? "following" : "category" });
    toast("Your CSV is downloading.");
  }

  return (
    <div className="mt-5 border-t border-line pt-4">
      <label className="label" htmlFor="export-list">Export as CSV</label>
      <div className="flex flex-wrap items-center gap-2">
        <select id="export-list" className="select w-auto min-w-0 max-w-full flex-1 sm:flex-none" value={list} onChange={(e) => setList(e.target.value)} disabled={busy}>
          <option value="following">Brands I follow</option>
          <optgroup label="A niche’s brand directory (its top 100 brands)">
            {CATEGORIES.map((c) => <option key={c.slug} value={c.slug}>{c.name}</option>)}
          </optgroup>
        </select>
        <button type="button" className="btn btn-ink" onClick={() => void run()} disabled={busy || left <= 0 || nothing} aria-busy={busy}>
          {busy && <span className="spinner" aria-hidden />}
          {busy ? "Preparing…" : "Export CSV"}
        </button>
      </div>
      <p className="mt-2 text-xs text-ink-3" aria-live="polite">
        {left > 0
          ? <><span className="num">{left}</span> of <span className="num">{limit}</span> exports left this month on {planName}. Downloading the same list again on the same day doesn&apos;t use another.</>
          : <>You&apos;ve used all <span className="num">{limit}</span> exports on {planName} this month. They reset on the 1st.{data.plan.id !== "studio" && <> <PendingLink href="/pricing?from=export" className="underline underline-offset-4">Compare plans</PendingLink></>}</>}
        {nothing && left > 0 && " Follow a brand first, or pick a niche."}
      </p>
    </div>
  );
}
