/**
 * Plans and their limits — the single source of truth. Pricing page, checkout, limit checks, the alert engine and
 * the account page all read this. Prices here are display values; Stripe price ids come from env (lib/env.ts).
 *
 * Calibration: Free shows the product working but a week late and only weekly — enough to see that brands are
 * sponsoring creators like you, not enough to act first. $10 Scout removes the delay and turns on instant alerts
 * for the brands you follow. $20 Pro makes every rule instant and adds spend signals + exports. $30 Studio is for
 * people running several outlets (webhooks, 5 outlets, full history). One person per account (Terms).
 */
export type PlanId = "free" | "scout" | "pro" | "studio";
export type PaidPlanId = Exclude<PlanId, "free">;
export type Cadence = "instant" | "daily" | "weekly";
export type Interval = "month" | "year";

export interface PlanLimits {
  /** Saved alert rules. */
  rules: number;
  /** Brands you can follow (every event about them alerts you). */
  brandFollows: number;
  /** Creators (competitor outlets) you can follow. */
  creatorFollows: number;
  /** Cadences a rule may use; anything faster is delivered at the fastest allowed. */
  ruleCadences: Cadence[];
  /** Cadences a follow may use. */
  followCadences: Cadence[];
  /** Instant alerts on the free plan: a monthly taste. Infinity = unlimited. */
  instantPerMonth: number;
  /** The feed and brand pages hide the newest N days of sponsorships. */
  feedDelayDays: number;
  /** How far back sponsorship history goes on brand / creator pages. null = everything we have. */
  historyDays: number | null;
  /** Full brand profiles (program details, all sponsored creators) per month. */
  profileViewsPerMonth: number;
  /** Your own outlets (channel, podcast, newsletter) used to match brands to you. */
  outlets: number;
  /** Deals in the pipeline tracker. */
  deals: number;
  /** CSV exports of brand lists per month (never includes YouTube API fields). */
  exportsPerMonth: number;
  /** Spend-signal alerts: hiring for creator marketing, sponsoring sprees (in alerts only). */
  spendSignals: boolean;
  /** Slack / Discord / generic webhook delivery. */
  webhooks: boolean;
}

export interface Plan {
  id: PlanId;
  name: string;
  tagline: string;
  /** USD per month, billed monthly. */
  monthly: number;
  /** USD per year, billed yearly (two months free). */
  yearly: number;
  limits: PlanLimits;
  /** Bullet list for the pricing page, plain text (HTML text, never images). */
  highlights: string[];
}

const INF = Number.POSITIVE_INFINITY;

export const PLANS: Record<PlanId, Plan> = {
  free: {
    id: "free",
    name: "Free",
    tagline: "See who is paying creators — a week late.",
    monthly: 0,
    yearly: 0,
    limits: {
      rules: 1,
      brandFollows: 3,
      creatorFollows: 3,
      ruleCadences: ["weekly"],
      followCadences: ["weekly"],
      instantPerMonth: 1,
      feedDelayDays: 7,
      historyDays: 90,
      profileViewsPerMonth: 10,
      outlets: 1,
      deals: 5,
      exportsPerMonth: 0,
      spendSignals: false,
      webhooks: false,
    },
    highlights: [
      "Weekly digest of new sponsors in your niche",
      "1 alert rule, follow 3 brands and 3 creators",
      "1 instant alert a month to try it",
      "Feed delayed 7 days, 90 days of history",
      "10 full brand profiles a month",
      "Deal tracker for up to 5 deals",
    ],
  },
  scout: {
    id: "scout",
    name: "Scout",
    tagline: "Know the day a brand starts spending.",
    monthly: 10,
    yearly: 100,
    limits: {
      rules: 3,
      brandFollows: 25,
      creatorFollows: 10,
      ruleCadences: ["daily", "weekly"],
      followCadences: ["instant", "daily", "weekly"],
      instantPerMonth: INF,
      feedDelayDays: 0,
      historyDays: 365,
      profileViewsPerMonth: INF,
      outlets: 1,
      deals: 25,
      exportsPerMonth: 0,
      spendSignals: false,
      webhooks: false,
    },
    highlights: [
      "Live feed — no delay",
      "Instant push + email for the 25 brands you follow",
      "3 alert rules with a daily digest",
      "Follow 10 competitor creators",
      "Unlimited brand profiles, 12 months of history",
      "Deal tracker for up to 25 deals",
    ],
  },
  pro: {
    id: "pro",
    name: "Pro",
    tagline: "Be the first pitch in the inbox.",
    monthly: 20,
    yearly: 200,
    limits: {
      rules: 15,
      brandFollows: 100,
      creatorFollows: 50,
      ruleCadences: ["instant", "daily", "weekly"],
      followCadences: ["instant", "daily", "weekly"],
      instantPerMonth: INF,
      feedDelayDays: 0,
      historyDays: 730,
      profileViewsPerMonth: INF,
      outlets: 2,
      deals: INF,
      exportsPerMonth: 10,
      spendSignals: true,
      webhooks: false,
    },
    highlights: [
      "Everything in Scout",
      "Instant alerts on all 15 rules",
      "Spend-signal alerts: brands hiring for creator marketing or on a sponsoring spree",
      "Follow 100 brands and 50 creators",
      "24 months of history, 10 CSV exports a month",
      "Unlimited deal tracker, 2 outlets",
    ],
  },
  studio: {
    id: "studio",
    name: "Studio",
    tagline: "For creators running several shows.",
    monthly: 30,
    yearly: 300,
    limits: {
      rules: 50,
      brandFollows: 500,
      creatorFollows: 250,
      ruleCadences: ["instant", "daily", "weekly"],
      followCadences: ["instant", "daily", "weekly"],
      instantPerMonth: INF,
      feedDelayDays: 0,
      historyDays: null,
      profileViewsPerMonth: INF,
      outlets: 5,
      deals: INF,
      exportsPerMonth: 50,
      spendSignals: true,
      webhooks: true,
    },
    highlights: [
      "Everything in Pro",
      "Slack, Discord and webhook delivery",
      "5 outlets matched separately",
      "50 rules, follow 500 brands and 250 creators",
      "Full history, 50 CSV exports a month",
      "Priority support",
    ],
  },
};

export const PLAN_ORDER: PlanId[] = ["free", "scout", "pro", "studio"];
export const PAID_PLANS: PaidPlanId[] = ["scout", "pro", "studio"];

export function isPaidPlan(p: string | null | undefined): p is PaidPlanId {
  return p === "scout" || p === "pro" || p === "studio";
}

export function planRank(p: PlanId): number {
  return PLAN_ORDER.indexOf(p);
}

/** The fastest cadence a plan allows for a rule or follow; a slower requested cadence is kept. */
export function effectiveCadence(plan: PlanId, kind: "rule" | "follow", wanted: Cadence): Cadence {
  const allowed = kind === "rule" ? PLANS[plan].limits.ruleCadences : PLANS[plan].limits.followCadences;
  if (allowed.includes(wanted)) return wanted;
  const order: Cadence[] = ["instant", "daily", "weekly"];
  for (const c of order.slice(order.indexOf(wanted))) if (allowed.includes(c)) return c;
  return allowed[allowed.length - 1];
}

/** "Unlimited" for Infinity in UI copy. */
export function limitText(n: number): string {
  return Number.isFinite(n) ? n.toLocaleString("en-US") : "Unlimited";
}

export const REFUND_DAYS = 14;

/** Reverse trial: every new account is Pro for this many days, no card, then Free (users.trialEndsAt). Client-safe. */
export const REVERSE_TRIAL_DAYS = 7;
