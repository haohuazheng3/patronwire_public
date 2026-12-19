/**
 * The alert engine's decisions as pure functions (unit-tested in tests/alerts/policy.test.ts): which of a user's rules
 * and follows an event matches, how fast it is delivered (plan cadence, freshness, confidence, quiet hours), the free
 * plan's monthly instant alert, the hourly push cap and coalescing, and the channel choice (push first, email fallback).
 */
import { CONFIDENCE, EVENT_KIND_NAME } from "@/lib/intel/taxonomy";
import { PLANS, effectiveCadence, type Cadence, type PlanId } from "@/lib/plans";
import { hasMobileDevice, phonesQuiet, type PhoneSigns } from "@/lib/push/platform";
import { kindAllowed, ruleMatchesEvent, type MatchEvent, type RuleFilters } from "./rules";
import { quietDueAt } from "./time";

/** An event older than this (by when it happened) is news for a digest, not a push. */
export const FRESH_FOR_MS = 72 * 3600 * 1000;
/** At most this many pushes per user in any rolling hour; the rest wait for the next digest. */
export const MAX_PUSHES_PER_HOUR = 6;
/** More than this many alerts due for one user in one pass become a single "N new matches" push. */
export const COALESCE_OVER = 3;

const CADENCE_ORDER: Cadence[] = ["instant", "daily", "weekly"];
export function fasterCadence(a: Cadence, b: Cadence): Cadence {
  return CADENCE_ORDER.indexOf(a) <= CADENCE_ORDER.indexOf(b) ? a : b;
}

/** Where a match goes when it may not be instant: the daily digest if the plan has one, else the weekly. */
export function digestFallback(plan: PlanId): "daily" | "weekly" {
  const l = PLANS[plan].limits;
  return l.ruleCadences.includes("daily") || l.followCadences.includes("daily") ? "daily" : "weekly";
}

/** Can this plan receive a daily digest at all (a downgraded user's pending daily matches move to the weekly)? */
export function planHasDaily(plan: PlanId): boolean {
  return digestFallback(plan) === "daily";
}

/**
 * Which digests go out for a member now. `wanted`: the cadences with pending matches whose local hour has come. A plan
 * without a daily digest (a trial that ended, a downgrade) moves its pending daily matches to the weekly
 * (`moveDailyToWeekly`); they go out with the weekly digest when that is due now (Mondays), else on the next Monday.
 */
export function digestCadences(plan: PlanId, wanted: ("daily" | "weekly")[], weeklyDueNow: boolean): { cadences: ("daily" | "weekly")[]; moveDailyToWeekly: boolean } {
  if (planHasDaily(plan) || !wanted.includes("daily")) return { cadences: wanted, moveDailyToWeekly: false };
  return { cadences: weeklyDueNow ? ["weekly"] : [], moveDailyToWeekly: true };
}

/** Fresh and confident enough to interrupt someone: never a late-detected sponsorship or anything older than 72 h. */
export function instantEligible(e: Pick<MatchEvent, "confidence" | "occurredAt" | "late" | "sponsorshipId">, now: Date): boolean {
  if (e.confidence < CONFIDENCE.instant) return false;
  if (e.sponsorshipId != null && e.late) return false;
  return now.getTime() - e.occurredAt.getTime() <= FRESH_FOR_MS;
}

/** How valuable a match is (picks the free plan's one instant alert and orders digests). Higher = better. */
const KIND_WEIGHT: Record<string, number> = {
  program_opened: 60,
  campaign_new: 58,
  small_creator: 52,
  brand_new: 46,
  campaign_budget_low: 44,
  brand_back: 40,
  hiring: 38,
  spend_burst: 36,
  brand_new_platform: 34,
  program_changed: 32,
  sponsorship: 30,
  program_closed: 20,
};
export function matchScore(e: Pick<MatchEvent, "kind" | "confidence" | "payoutUsd">, viaFollow: boolean): number {
  return (KIND_WEIGHT[e.kind] ?? 25) + e.confidence / 10 + Math.min(e.payoutUsd ?? 0, 5000) / 500 + (viaFollow ? 10 : 0);
}

export interface RuleRef { id: string; name: string; filters: RuleFilters; cadence: Cadence }
export interface FollowRef { targetType: "brand" | "creator"; targetId: number; name: string }
export interface UserCtx { id: string; plan: PlanId; timezone: string; quietStart: number; quietEnd: number }

export interface MatchCandidate {
  userId: string;
  eventId: number;
  ruleIds: string[];
  viaFollow: boolean;
  reason: string;
  mode: Cadence;
  dueAt: Date;
  /** Would be instant if the plan allowed it (the free monthly instant picks among these). */
  eligible: boolean;
  score: number;
}

/** "Matches your rule “AI tools”" / "You follow Notion · matches your rule “Small pods”". ≤ 200 chars. */
export function reasonText(ruleNames: string[], followNames: string[]): string {
  const q = (s: string) => `“${s.length > 48 ? `${s.slice(0, 47)}…` : s}”`;
  const rules =
    ruleNames.length === 0 ? "" :
    ruleNames.length === 1 ? `your rule ${q(ruleNames[0])}` :
    ruleNames.length === 2 ? `your rules ${q(ruleNames[0])} and ${q(ruleNames[1])}` :
    `${ruleNames.length} of your rules`;
  const follow = followNames.length ? `You follow ${[...new Set(followNames)].slice(0, 2).join(" and ")}` : "";
  const out = follow && rules ? `${follow} · matches ${rules}` : follow || (rules ? `Matches ${rules}` : "Matches your alerts");
  return out.slice(0, 200);
}

/**
 * One event against one user's effective rules and follows. Null when nothing matches or the plan does not receive
 * this kind. Mode = the fastest cadence any matching rule or follow asks for, capped by the plan; then freshness and
 * confidence decide whether "instant" stands (else the plan's digest); then quiet hours set dueAt.
 */
export function matchForUser(e: MatchEvent, user: UserCtx, rules: RuleRef[], follows: FollowRef[], now: Date): MatchCandidate | null {
  if (!kindAllowed(user.plan, e.kind)) return null;
  const hitRules = rules.filter((r) => ruleMatchesEvent(r.filters, e));
  const hitFollows = follows.filter((f) =>
    f.targetType === "brand" ? f.targetId === e.brandId || (e.parentBrandId != null && f.targetId === e.parentBrandId) : e.creatorId != null && f.targetId === e.creatorId,
  );
  if (hitRules.length === 0 && hitFollows.length === 0) return null;
  let mode: Cadence = "weekly";
  for (const r of hitRules) mode = fasterCadence(mode, effectiveCadence(user.plan, "rule", r.cadence));
  // Follows have no cadence of their own yet (schema): they ask for instant, capped by the plan.
  if (hitFollows.length) mode = fasterCadence(mode, effectiveCadence(user.plan, "follow", "instant"));
  const eligible = instantEligible(e, now);
  if (mode === "instant" && !eligible) mode = digestFallback(user.plan);
  const dueAt = mode === "instant" ? quietDueAt(now, user.timezone, user.quietStart, user.quietEnd) : now;
  const viaFollow = hitFollows.length > 0;
  return {
    userId: user.id,
    eventId: e.id,
    ruleIds: hitRules.map((r) => r.id),
    viaFollow,
    reason: reasonText(hitRules.map((r) => r.name), hitFollows.map((f) => f.name)),
    mode,
    dueAt,
    eligible,
    score: matchScore(e, viaFollow),
  };
}

/**
 * The free plan's taste of instant: among one user's new matches of this pass that would have been instant on a paid
 * plan, the most valuable one. (The monthly counter itself is consumeUsage's job, after the row is written.)
 */
export function pickFreeInstant(cands: MatchCandidate[]): MatchCandidate | null {
  let best: MatchCandidate | null = null;
  for (const c of cands) if (c.eligible && c.mode !== "instant" && (!best || c.score > best.score)) best = c;
  return best;
}

/** New matches one member may get in one matching pass; the rest are counted, never written (Neon has 1 GB). */
export const MAX_NEW_PER_USER_PER_PASS = 200;
/** Pending matches one member may hold; the oldest beyond this are skipped (they stay in the inbox, never sent). */
export const MAX_PENDING_PER_USER = 500;

/**
 * Per-member cap on new matches in one pass: each member keeps their most valuable candidates up to what is left of
 * `max` (`taken` counts what earlier batches of the pass kept, and is updated). Returns the kept candidates and how
 * many were dropped.
 */
export function capCandidates(cands: MatchCandidate[], taken: Map<string, number>, max = MAX_NEW_PER_USER_PER_PASS): { keep: MatchCandidate[]; dropped: number } {
  const byUser = new Map<string, MatchCandidate[]>();
  for (const c of cands) byUser.set(c.userId, [...(byUser.get(c.userId) ?? []), c]);
  const keep: MatchCandidate[] = [];
  let dropped = 0;
  for (const [userId, list] of byUser) {
    const left = Math.max(0, max - (taken.get(userId) ?? 0));
    const kept = list.length <= left ? list : [...list].sort((a, b) => b.score - a.score).slice(0, left);
    dropped += list.length - kept.length;
    taken.set(userId, (taken.get(userId) ?? 0) + kept.length);
    keep.push(...kept);
  }
  return { keep, dropped };
}

export type InstantBatch = { kind: "demote" } | { kind: "coalesce" } | { kind: "individual" };

/**
 * How one user's due instant alerts go out in this pass, given the pushes they had in the last hour:
 *  - the hourly cap is used up → all of them wait for the digest;
 *  - more than COALESCE_OVER due, or more than the pushes left this hour → one "N new matches" push (one email);
 *  - otherwise one push each.
 */
export function planInstantBatch(due: number, pushesLastHour: number, cap = MAX_PUSHES_PER_HOUR, over = COALESCE_OVER): InstantBatch {
  const left = cap - pushesLastHour;
  if (left <= 0) return { kind: "demote" };
  if (due > over || due > left) return { kind: "coalesce" };
  return { kind: "individual" };
}

/**
 * Should this member get alerts by email as well as push? Members who asked for it (users.email_with_push), members
 * whose devices are all computers (a computer only shows pushes while awake), and members whose phones stopped
 * confirming pushes for a week (the push service answers 201 for a deleted Home Screen app).
 */
export function wantsEmailToo(emailWithPush: boolean, devices: PhoneSigns[], now: Date): boolean {
  return emailWithPush || !hasMobileDevice(devices) || phonesQuiet(devices, now);
}

/**
 * Which alerts go out by email (PickupChecker's channel policy): the ones no device received (no device, or every
 * push failed), or all of them when the member has devices but wants email too. Never anything for an opted-out member.
 */
export function emailPlan<T>(all: T[], fallback: T[], hasDevices: boolean, emailToo: boolean, optedOut: boolean): T[] {
  if (optedOut) return [];
  return hasDevices && emailToo ? all : fallback;
}

/** Free members see digest-bound matches a feed-delay late in the inbox (the monthly instant one is theirs at once). */
export function lockedForPlan(plan: PlanId, m: { mode: string; createdAt: Date }, now: Date): { locked: boolean; unlocksAt: Date | null } {
  const days = PLANS[plan].limits.feedDelayDays;
  if (days <= 0 || m.mode === "instant") return { locked: false, unlocksAt: null };
  const unlocksAt = new Date(m.createdAt.getTime() + days * 86_400_000);
  return unlocksAt.getTime() > now.getTime() ? { locked: true, unlocksAt } : { locked: false, unlocksAt: null };
}

export function kindName(kind: string): string {
  return EVENT_KIND_NAME[kind] ?? "Alert";
}
