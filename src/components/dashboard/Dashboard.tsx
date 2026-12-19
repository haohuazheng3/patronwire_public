"use client";
/**
 * The member dashboard: a header module (plan, unseen count, trial), tabs (?tab=inbox|rules|following|deals|settings|plan,
 * switched in place with history.pushState — no navigation, no loader), and the tab's own modules below.
 * All data arrives with the page (server-rendered from Neon for this member only); changes are optimistic.
 * After a plan change in the Plan tab (billing's PlanPanel dispatches PLAN_CHANGED_EVENT), plan, limits, rules,
 * follows and the inbox page are fetched again so every limit and lock on the page follows the new plan without a reload.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PLANS } from "@/lib/plans";
import type { DashboardData, FollowView, InboxPage, PlanView, RuleView, SettingsView } from "@/lib/alerts/types";
import { PendingLink } from "@/components/ui/PendingLink";
import { api } from "./api";
import { Deals } from "./Deals";
import { daysLeft } from "./format";
import { Following } from "./Following";
import { Inbox } from "./Inbox";
import { Onboarding } from "./Onboarding";
import { PlanTab } from "./PlanTab";
import { Rules } from "./Rules";
import { Settings } from "./Settings";
import type { InboxView } from "./inboxState";
import { DashCtx, PLAN_CHANGED_EVENT, TABS, TAB_NAME, asTab, type Dash, type Tab } from "./state";
import { ToastProvider } from "./Toast";

export interface DashboardProps {
  initial: DashboardData;
  tab: string | null;
  focus: number | null;
  setup: boolean;
  unsubscribed: boolean;
}

export function Dashboard(props: DashboardProps) {
  return (
    <ToastProvider>
      <DashboardInner {...props} />
    </ToastProvider>
  );
}

function DashboardInner({ initial, tab: initialTab, focus: initialFocus, setup, unsubscribed }: DashboardProps) {
  const [data, setData] = useState<DashboardData>(initial);
  const [tab, setTab] = useState<Tab>(asTab(initialTab));
  const [onboarding, setOnboarding] = useState<boolean>(setup || !initial.settings.onboardedAt);
  const [inbox, setInbox] = useState<InboxView>(() => ({ filter: "all", kind: "", page: initial.inbox }));
  const [focus, setFocus] = useState<number | null>(initialFocus);
  const clearFocus = useCallback(() => setFocus(null), []);

  // The inbox filter in force, for a refresh started outside the inbox tab.
  const inboxNow = useRef(inbox);
  useEffect(() => {
    inboxNow.current = inbox;
  }, [inbox]);

  // A plan change, cancellation or resume in the Plan tab: the server's view of plan, limits and what is in force,
  // and the inbox page (an upgrade unlocks the Free plan's delayed matches). Once at once and once a few seconds later
  // (the Stripe webhook may land after the page heard back).
  useEffect(() => {
    let later: number | undefined;
    const refresh = async () => {
      const { filter, kind } = inboxNow.current;
      const q = new URLSearchParams({ filter });
      if (kind) q.set("kind", kind);
      const [me, rules, follows, page] = await Promise.all([
        api<{ plan: PlanView; settings: SettingsView }>("/api/me"),
        api<{ rules: RuleView[] }>("/api/rules"),
        api<{ follows: FollowView[] }>("/api/follows"),
        api<InboxPage>(`/api/matches?${q}`),
      ]);
      setData((d) => ({
        ...d,
        ...(me.ok && me.data.plan ? { plan: me.data.plan, settings: me.data.settings ?? d.settings } : {}),
        ...(rules.ok && Array.isArray(rules.data.rules) ? { rules: rules.data.rules } : {}),
        ...(follows.ok && Array.isArray(follows.data.follows) ? { follows: follows.data.follows } : {}),
        ...(page.ok && Array.isArray(page.data.items) ? { inbox: { ...d.inbox, unseen: page.data.unseen } } : {}),
      }));
      if (page.ok && Array.isArray(page.data.items)) setInbox((v) => (v.filter === filter && v.kind === kind ? { ...v, page: page.data } : v));
    };
    const onChanged = () => {
      void refresh();
      window.clearTimeout(later);
      later = window.setTimeout(() => void refresh(), 5_000);
    };
    window.addEventListener(PLAN_CHANGED_EVENT, onChanged);
    return () => {
      window.removeEventListener(PLAN_CHANGED_EVENT, onChanged);
      window.clearTimeout(later);
    };
  }, []);

  const go = useCallback((next: Tab, params?: Record<string, string>) => {
    setTab(next);
    const url = new URL(window.location.href);
    url.search = "";
    if (next !== "inbox") url.searchParams.set("tab", next);
    for (const [k, v] of Object.entries(params ?? {})) url.searchParams.set(k, v);
    url.hash = "";
    window.history.pushState({ tab: next }, "", url);
    window.scrollTo({ top: 0, behavior: "auto" });
  }, []);

  useEffect(() => {
    const onPop = () => setTab(asTab(new URL(window.location.href).searchParams.get("tab")));
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const ctx = useMemo<Dash>(() => ({ data, setData, go, inbox, setInbox, focus, clearFocus }), [data, go, inbox, focus, clearFocus]);
  const plan = PLANS[data.plan.id];
  const trialDays = data.plan.status == null ? daysLeft(data.plan.trialEndsAt) : null;
  const unseen = data.inbox.unseen;

  const finishOnboarding = () => {
    setOnboarding(false);
    const url = new URL(window.location.href);
    if (url.searchParams.has("setup")) {
      url.searchParams.delete("setup");
      window.history.replaceState(window.history.state, "", url);
    }
  };

  return (
    <DashCtx.Provider value={ctx}>
      <div className="container-site grid gap-4 pb-24 pt-6 sm:gap-5 sm:pt-10">
        <header className="pane flex flex-wrap items-end justify-between gap-4 p-5 sm:p-7">
          <div className="min-w-0">
            <div className="eyebrow">Dashboard</div>
            <h1 className="h1 mt-1">Your alerts</h1>
            <p className="mt-2 text-sm text-ink-2">
              {plan.name} plan
              {trialDays != null && trialDays > 0 && <> · Pro trial, <span className="num">{trialDays}</span> day{trialDays === 1 ? "" : "s"} left</>}
              {data.plan.cancelAtPeriodEnd && <> · cancels at period end</>}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {data.plan.id === "free" && <PendingLink href="/pricing?from=dashboard" className="btn btn-ghost btn-sm">Upgrade</PendingLink>}
            <PendingLink href="/new-sponsors" className="btn btn-quiet btn-sm">Browse new sponsors</PendingLink>
          </div>
        </header>

        <nav aria-label="Dashboard sections" className="pane -mx-0 overflow-x-auto p-1.5 [scrollbar-width:none]">
          <ul className="flex min-w-max gap-1" role="tablist">
            {TABS.map((t) => (
              <li key={t} role="presentation">
                <a
                  role="tab"
                  aria-selected={tab === t}
                  href={t === "inbox" ? "/dashboard" : `/dashboard?tab=${t}`}
                  onClick={(e) => {
                    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                    e.preventDefault();
                    if (t !== tab) go(t);
                  }}
                  className={`flex items-center gap-1.5 rounded-full px-4 py-2 text-sm font-medium transition-colors ${tab === t ? "bg-ink text-on-ink" : "text-ink-2 hover:bg-fill-1"}`}
                >
                  {TAB_NAME[t]}
                  {t === "inbox" && unseen > 0 && (
                    <span className={`num rounded-full px-1.5 text-[11px] ${tab === t ? "bg-on-ink/20" : "bg-fill-2"}`} aria-label={`${unseen} unseen`}>{unseen > 99 ? "99+" : unseen}</span>
                  )}
                </a>
              </li>
            ))}
          </ul>
        </nav>

        {onboarding && <Onboarding onDone={finishOnboarding} />}

        <div role="tabpanel" aria-label={TAB_NAME[tab]} className="fade-in" key={tab}>
          {tab === "inbox" && <Inbox />}
          {tab === "rules" && <Rules />}
          {tab === "following" && <Following />}
          {tab === "deals" && <Deals />}
          {tab === "settings" && <Settings unsubscribed={unsubscribed} />}
          {tab === "plan" && <PlanTab />}
        </div>
      </div>
    </DashCtx.Provider>
  );
}
