/**
 * The pricing page's comparison table, generated from PlanLimits (lib/plans.ts) — never typed out by hand, so it
 * cannot drift from what the limits actually enforce. Record<keyof PlanLimits, …> makes a new limit a compile error
 * until it has a row.
 */
import { PLANS, PLAN_ORDER, limitText, type Cadence, type PlanId, type PlanLimits } from "../plans";

export type Cell = { kind: "text"; text: string } | { kind: "bool"; on: boolean };

interface RowSpec<K extends keyof PlanLimits> {
  label: string;
  help: string;
  cell: (v: PlanLimits[K]) => Cell;
}

const text = (t: string): Cell => ({ kind: "text", text: t });
const count = (n: number): Cell => text(limitText(n));
const perMonth = (n: number): Cell => (n <= 0 ? text("—") : text(Number.isFinite(n) ? `${limitText(n)} a month` : "Unlimited"));

const CADENCE_TEXT: Record<Cadence, string> = { instant: "Instant", daily: "Daily digest", weekly: "Weekly digest" };
/** The fastest cadence allowed (lists are any order). */
export function fastest(cadences: Cadence[]): string {
  for (const c of ["instant", "daily", "weekly"] as Cadence[]) if (cadences.includes(c)) return CADENCE_TEXT[c];
  return "—";
}

export function historyText(days: number | null): string {
  if (days === null) return "Everything we have";
  if (days > 0 && days % 365 === 0) return `${(days / 365) * 12} months`;
  return `${days} days`;
}

const ROWS: { [K in keyof PlanLimits]: RowSpec<K> } = {
  feedDelayDays: {
    label: "Sponsorship feed",
    help: "How fresh the feed and brand pages are: free accounts see sponsorships a week after the content was published.",
    cell: (d) => text(d <= 0 ? "Live" : `${d} days late`),
  },
  followCadences: {
    label: "Alerts for brands you follow",
    help: "The fastest an alert about a followed brand or creator can reach you.",
    cell: (c) => text(fastest(c)),
  },
  ruleCadences: {
    label: "Alerts from your rules",
    help: "The fastest a saved rule (niche, platform, audience size…) can alert you.",
    cell: (c) => text(fastest(c)),
  },
  instantPerMonth: {
    label: "Instant alerts",
    help: "Push or email the moment we detect a match.",
    cell: (n) => (Number.isFinite(n) ? text(`${limitText(n)} a month`) : text("Unlimited")),
  },
  rules: { label: "Alert rules", help: "Saved “tell me when…” rules.", cell: count },
  brandFollows: { label: "Brands you can follow", help: "Every new sponsorship or program change from these brands alerts you.", cell: count },
  creatorFollows: { label: "Creators you can follow", help: "Competitor channels, shows and newsletters whose new sponsors you want to see.", cell: count },
  historyDays: { label: "Sponsorship history", help: "How far back brand and creator pages go.", cell: (d) => text(historyText(d)) },
  // Partnership contacts are paid-only (GET /api/brand/[slug]/contact answers 402 on Free, docs/contracts.md).
  profileViewsPerMonth: { label: "Full brand profiles", help: "Program details and every sponsored creator (partnership email on paid plans).", cell: perMonth },
  spendSignals: { label: "Spend signals", help: "Alerts when a brand starts hiring for creator marketing or goes on a sponsoring spree — early signs it has budget.", cell: (on) => ({ kind: "bool", on }) },
  outlets: { label: "Your outlets", help: "Your own channels, podcasts or newsletters, each matched to brands separately.", cell: count },
  deals: { label: "Deal tracker", help: "Deals in your pipeline, from first contact to paid.", cell: count },
  exportsPerMonth: { label: "CSV exports", help: "Brand lists to a spreadsheet (YouTube API data is never exported).", cell: perMonth },
  webhooks: { label: "Slack, Discord & webhooks", help: "Alerts delivered to your team's tools.", cell: (on) => ({ kind: "bool", on }) },
};

export interface CompareRow {
  key: keyof PlanLimits;
  label: string;
  help: string;
  cells: Record<PlanId, Cell>;
}

export function compareRows(): CompareRow[] {
  return (Object.keys(ROWS) as (keyof PlanLimits)[]).map((key) => {
    const spec = ROWS[key] as RowSpec<typeof key>;
    const cells = Object.fromEntries(PLAN_ORDER.map((p) => [p, (spec.cell as (v: unknown) => Cell)(PLANS[p].limits[key])])) as Record<PlanId, Cell>;
    return { key, label: spec.label, help: spec.help, cells };
  });
}

export function cellText(c: Cell): string {
  return c.kind === "text" ? c.text : c.on ? "Included" : "Not included";
}
