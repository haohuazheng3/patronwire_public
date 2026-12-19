"use client";
/**
 * The dashboard's shared state: the server's first snapshot, kept current by every optimistic change. The inbox list
 * (filter, alert type, loaded page) lives here too, so switching tabs and back keeps what was dismissed or saved.
 */
import { createContext, useContext, type Dispatch, type SetStateAction } from "react";
import type { DashboardData } from "@/lib/alerts/types";
import type { InboxView } from "./inboxState";

export const TABS = ["inbox", "rules", "following", "deals", "settings", "plan"] as const;
export type Tab = (typeof TABS)[number];
export const TAB_NAME: Record<Tab, string> = { inbox: "Inbox", rules: "Rules", following: "Following", deals: "Deals", settings: "Settings", plan: "Plan" };

export function asTab(v: string | null | undefined): Tab {
  return (TABS as readonly string[]).includes(v ?? "") ? (v as Tab) : "inbox";
}

export interface Dash {
  data: DashboardData;
  setData: Dispatch<SetStateAction<DashboardData>>;
  go(tab: Tab, params?: Record<string, string>): void;
  inbox: InboxView;
  setInbox: Dispatch<SetStateAction<InboxView>>;
  /** The match a push or an email opened (?m=), until the inbox has brought it into view once. */
  focus: number | null;
  clearFocus(): void;
}

/** Billing (components/billing/PlanPanel) dispatches this on window after a plan change, cancel or resume. */
export { PLAN_CHANGED_EVENT } from "@/components/billing/events";

export const DashCtx = createContext<Dash | null>(null);

export function useDash(): Dash {
  const d = useContext(DashCtx);
  if (!d) throw new Error("useDash outside the dashboard");
  return d;
}
