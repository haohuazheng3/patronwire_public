/**
 * Delivery-time re-check of why a match exists. A match is made when the event arrives; it may go out hours later
 * (quiet hours) or days later (digests). By then the member may have deleted or paused the rule, unfollowed the brand,
 * or moved to a plan without instant alerts. Pure: unit-tested in tests/alerts/standing.test.ts.
 */
import { PLANS, effectiveCadence, type Cadence, type PlanId } from "@/lib/plans";
import { fasterCadence } from "./policy";
import { effectiveIds, kindAllowed } from "./rules";

/** An active, unpaused rule of the member (alert_rules). */
export interface StandingRule { id: string; cadence: string; createdAt: Date }
/** A follow of the member (follows). */
export interface StandingFollow { targetType: string; targetId: number; createdAt: Date }
export interface UserSources { rules: StandingRule[]; follows: StandingFollow[] }
/** What a follow is checked against: the event's brand (or its parent brand) and creator. */
export interface EventTargets { brandId: number; parentBrandId: number | null; creatorId: number | null }

const asCadence = (s: string): Cadence => (s === "daily" || s === "weekly" ? s : "instant");

/**
 * The fastest cadence any of the match's reasons still asks for under the plan in force now, or null when none of them
 * stands any more (every rule deleted, paused or over the plan's rule limit; the follow gone or over the follow limit;
 * the event's kind no longer in the plan). Same rules as matching (policy.ts matchForUser, match.ts effective rules /
 * follows). `kind`: the event's kind (EventView.kind).
 */
export function standingCadence(plan: PlanId, m: { ruleIds: string[]; viaFollow: boolean }, src: UserSources, ev: EventTargets | null, kind: string): Cadence | null {
  if (!kindAllowed(plan, kind)) return null;
  const limits = PLANS[plan].limits;
  let mode: Cadence | null = null;
  if (m.ruleIds.length) {
    const eff = effectiveIds(src.rules, limits.rules);
    for (const r of src.rules) {
      if (!eff.has(r.id) || !m.ruleIds.includes(r.id)) continue;
      const c = effectiveCadence(plan, "rule", asCadence(r.cadence));
      mode = mode ? fasterCadence(mode, c) : c;
    }
  }
  if (m.viaFollow && ev) {
    const keyed = src.follows.map((f) => ({ ...f, id: `${f.targetType}:${f.targetId}` }));
    const effB = effectiveIds(keyed.filter((f) => f.targetType === "brand"), limits.brandFollows);
    const effC = effectiveIds(keyed.filter((f) => f.targetType === "creator"), limits.creatorFollows);
    const hit = keyed.some((f) =>
      f.targetType === "brand"
        ? effB.has(f.id) && (f.targetId === ev.brandId || (ev.parentBrandId != null && f.targetId === ev.parentBrandId))
        : f.targetType === "creator" && effC.has(f.id) && ev.creatorId != null && f.targetId === ev.creatorId,
    );
    if (hit) {
      // Follows have no cadence of their own (schema): they ask for instant, capped by the plan.
      const c = effectiveCadence(plan, "follow", "instant");
      mode = mode ? fasterCadence(mode, c) : c;
    }
  }
  return mode;
}

export type InstantVerdict = { kind: "send" } | { kind: "demote"; mode: "daily" | "weekly" } | { kind: "skip" };

/**
 * What happens to a due instant match: nothing stands any more → skipped (it stays in the inbox); the plan no longer
 * sends it instantly → the digest its reasons ask for; else it goes out. The free plan's monthly instant alert
 * (`freeInstant`) was granted from the plan's allowance and goes out as granted.
 */
export function instantVerdict(standing: Cadence | null, freeInstant: boolean): InstantVerdict {
  if (standing == null) return { kind: "skip" };
  if (standing === "instant" || freeInstant) return { kind: "send" };
  return { kind: "demote", mode: standing };
}

/**
 * Was this match the free plan's monthly instant alert? match.ts writes the match and users.free_instant_used_at with
 * the same timestamp of one pass (only an allowance plan gets one, and only that one match of the pass is instant).
 * The plan in force now does not matter: a member who upgraded while it waited for quiet hours still gets it at once.
 */
export function isFreeInstant(matchCreatedAt: Date, freeInstantUsedAt: Date | null): boolean {
  if (!freeInstantUsedAt) return false;
  return matchCreatedAt.getTime() === freeInstantUsedAt.getTime();
}
