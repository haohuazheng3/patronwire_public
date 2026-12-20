/**
 * JSON shapes the dashboard APIs return and the dashboard renders. Types and constants only: imported by client
 * components, so nothing here may pull in server code.
 */
import type { Cadence, Interval, PlanId } from "@/lib/plans";
import type { RuleFilters } from "./rules";

export interface EventView {
  id: number;
  kind: string;
  kindName: string;
  title: string;
  occurredAt: string;
  confidence: number;
  /** Below the public confidence threshold: shown as "inferred", never as a disclosed sponsorship. */
  inferred: boolean;
  platform: string | null;
  audienceBand: string | null;
  categories: string[];
  payoutUsd: number | null;
  payModel: string | null;
  brand: { id: number; slug: string; name: string; domain: string };
  creator: { id: number; slug: string; title: string; platform: string; audienceBand: string | null } | null;
  /** ≤280-char snippet from the public source, and where it came from. */
  evidence: string | null;
  evidenceUrl: string | null;
  program: { slug: string; title: string; url: string; applyUrl: string | null } | null;
}

export type MatchState = "pending" | "sending" | "sent" | "coalesced" | "digested" | "skipped";

export interface InboxItem {
  id: number;
  kind: string;
  kindName: string;
  reason: string;
  mode: Cadence;
  state: MatchState;
  viaFollow: boolean;
  createdAt: string;
  seenAt: string | null;
  savedAt: string | null;
  dismissedAt: string | null;
  /** Free plan: digest-bound matches unlock a feed-delay after they are found. The event is withheld until then. */
  locked: boolean;
  unlocksAt: string | null;
  event: EventView | null;
}

export type InboxFilter = "all" | "unseen" | "saved" | "dismissed";

export interface InboxPage {
  items: InboxItem[];
  nextCursor: number | null;
  unseen: number;
}

/** A rule's webhook as the dashboard sees it. The URL itself is never sent back: its path is a secret. */
export interface RuleWebhookView {
  host: string;
  /** Host and the last characters of the URL, to tell two webhooks apart: "hooks.slack.com/…a1B2". */
  hint: string;
  kind: "slack" | "discord" | "generic";
  /** The member's plan delivers webhooks now (a rule keeps its webhook through a downgrade; it waits). */
  active: boolean;
  /** The latest delivery of an alert to it. */
  last: { status: "sent" | "failed" | "skipped"; at: string; error: string | null } | null;
}

export interface RuleView {
  id: string;
  name: string;
  filters: RuleFilters;
  cadence: Cadence;
  paused: boolean;
  /** Within the plan's rule limit (after a downgrade only the oldest rules stay in force). */
  effective: boolean;
  lastMatchedAt: string | null;
  createdAt: string;
  /** Slack / Discord / webhook delivery of this rule's alerts, when one is set. */
  webhook: RuleWebhookView | null;
}

export interface FollowView {
  targetType: "brand" | "creator";
  id: number;
  slug: string;
  name: string;
  /** brand: domain; creator: platform name. */
  sub: string;
  effective: boolean;
  /** Taken off PatronWire (opt-out / review): kept in the list so it can be unfollowed. */
  removed: boolean;
  createdAt: string;
}

export const DEAL_STAGES = ["to_contact", "contacted", "replied", "negotiating", "signed", "paid", "lost"] as const;
export type DealStage = (typeof DEAL_STAGES)[number];
export const DEAL_STAGE_NAME: Record<DealStage, string> = {
  to_contact: "To contact",
  contacted: "Contacted",
  replied: "Replied",
  negotiating: "Negotiating",
  signed: "Signed",
  paid: "Paid",
  lost: "Lost",
};
export const DELIVERABLES = ["integration", "dedicated", "short", "newsletter_ad", "podcast_read", "other"] as const;
export type Deliverable = (typeof DELIVERABLES)[number];
export const DELIVERABLE_NAME: Record<Deliverable, string> = {
  integration: "Integration",
  dedicated: "Dedicated video / episode",
  short: "Short",
  newsletter_ad: "Newsletter ad",
  podcast_read: "Podcast read",
  other: "Other",
};

export interface DealView {
  id: string;
  brandId: number | null;
  brandName: string;
  brandSlug: string | null;
  stage: DealStage;
  amountCents: number | null;
  currency: string;
  deliverable: Deliverable | null;
  platform: string | null;
  contactUrl: string | null;
  notes: string | null;
  matchId: number | null;
  contactedAt: string | null;
  closedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProfileView {
  id: string;
  platform: string;
  url: string | null;
  name: string | null;
  audience: number | null;
  audienceBand: string | null;
  categories: string[];
}

export interface DeviceView {
  id: string;
  /** Last 12 characters of the endpoint (lib/push/policy.ts endpointHash): lets a page find its own row. */
  endpointHash: string;
  platform: string;
  standalone: boolean;
  label: string;
  createdAt: string;
  lastSentAt: string | null;
  lastDeliveredAt: string | null;
  disabledAt: string | null;
  lastError: string | null;
}

export interface SettingsView {
  email: string;
  digestHour: number;
  timezone: string;
  quietStart: number;
  quietEnd: number;
  emailWithPush: boolean;
  emailOptOut: boolean;
  onboardedAt: string | null;
}

/** Plan limits with Infinity as null (JSON has no Infinity). */
export interface LimitsView {
  rules: number | null;
  brandFollows: number | null;
  creatorFollows: number | null;
  outlets: number | null;
  deals: number | null;
  /** CSV exports a month (0 = not on this plan). */
  exports: number;
  /** Slack / Discord / webhook delivery of rule alerts. */
  webhooks: boolean;
}

export interface UsageView {
  rules: number;
  brandFollows: number;
  creatorFollows: number;
  outlets: number;
  deals: number;
  /** CSV exports used this month (the limit is the plan's exportsPerMonth). */
  exports: number;
}

export interface PlanView {
  id: PlanId;
  name: string;
  interval: Interval | null;
  status: string | null;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  /** Reverse trial / comp: Pro until this time without a subscription. */
  trialEndsAt: string | null;
  limits: LimitsView;
  usage: UsageView;
}

export interface DashboardData {
  settings: SettingsView;
  plan: PlanView;
  rules: RuleView[];
  follows: FollowView[];
  deals: DealView[];
  profiles: ProfileView[];
  devices: DeviceView[];
  inbox: InboxPage;
}

export const finiteOrNull = (n: number): number | null => (Number.isFinite(n) ? n : null);
