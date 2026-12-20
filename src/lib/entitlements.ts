/**
 * What a person may do right now: their plan (from the best live subscription, or an admin comp in
 * users.trialEndsAt) and its limits. Everything that enforces a limit calls this; never read subscriptions directly.
 */
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db, schema } from "./db";
import { PLANS, isPaidPlan, planRank, type Interval, type Plan, type PlanId } from "./plans";

/** Subscription statuses that grant the plan. past_due keeps access while Stripe retries (dunning). */
export const LIVE_STATUSES = ["active", "trialing", "past_due"] as const;

export interface Entitlements {
  userId: string;
  plan: PlanId;
  info: Plan;
  interval: Interval | null;
  status: string | null;
  subscriptionId: string | null;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  /** Pro granted by hand until this time (no Stripe subscription). */
  compUntil: Date | null;
}

/**
 * How long past the end of its paid period a subscription still marked live keeps granting the plan. The mirror
 * only moves when Stripe tells us (webhooks) or the daily reconciliation reads it; if both fail, a subscription
 * that ended would otherwise grant its plan forever. Stripe moves current_period_end forward at every renewal, even
 * one whose payment is being retried (past_due), so a period that ended days ago means the row is stale, not that
 * the person is in dunning. Three days covers a late renewal event and a missed daily reconciliation.
 */
export const LAPSE_GRACE_MS = 3 * 86_400_000;

/** A row whose paid period ended more than LAPSE_GRACE_MS ago. An unknown period end is not judged. */
export function lapsed(row: { currentPeriodEnd: Date | null }, now: number = Date.now()): boolean {
  return row.currentPeriodEnd != null && row.currentPeriodEnd.getTime() + LAPSE_GRACE_MS < now;
}

/** The subscription that grants the plan right now, among rows with a live status: lapsed rows grant nothing. */
export function grantingSubscription<T extends { plan: string; updatedAt: Date | null; currentPeriodEnd: Date | null }>(rows: readonly T[], now: number = Date.now()): T | null {
  return pickLive(rows.filter((r) => !lapsed(r, now)));
}

/**
 * The subscription that grants the plan when a member somehow has more than one live: the highest plan, the newest
 * update breaking ties. Same rule as pickLiveSubscription in lib/billing/core.ts, which the billing panel uses, so
 * the panel and the limits never disagree.
 */
function pickLive<T extends { plan: string; updatedAt: Date | null }>(rows: readonly T[]): T | null {
  let best: T | null = null;
  for (const r of rows) {
    const rank = isPaidPlan(r.plan) ? planRank(r.plan) : 0;
    const bestRank = best && isPaidPlan(best.plan) ? planRank(best.plan) : 0;
    if (!best || rank > bestRank || (rank === bestRank && (r.updatedAt?.getTime() ?? 0) > (best.updatedAt?.getTime() ?? 0))) best = r;
  }
  return best;
}

export async function getEntitlements(userId: string): Promise<Entitlements> {
  const rows = await db()
    .select({
      id: schema.subscriptions.id,
      plan: schema.subscriptions.plan,
      interval: schema.subscriptions.interval,
      status: schema.subscriptions.status,
      currentPeriodEnd: schema.subscriptions.currentPeriodEnd,
      cancelAtPeriodEnd: schema.subscriptions.cancelAtPeriodEnd,
      updatedAt: schema.subscriptions.updatedAt,
    })
    .from(schema.subscriptions)
    .where(and(eq(schema.subscriptions.userId, userId), inArray(schema.subscriptions.status, [...LIVE_STATUSES])))
    .orderBy(desc(schema.subscriptions.updatedAt))
    .limit(10);
  const sub = grantingSubscription(rows);
  const [u] = await db().select({ trialEndsAt: schema.users.trialEndsAt }).from(schema.users).where(eq(schema.users.id, userId)).limit(1);
  const comp = u?.trialEndsAt && u.trialEndsAt.getTime() > Date.now() ? u.trialEndsAt : null;
  let plan: PlanId = sub && isPaidPlan(sub.plan) ? sub.plan : "free";
  if (comp && (plan === "free" || plan === "scout")) plan = "pro";
  return {
    userId,
    plan,
    info: PLANS[plan],
    interval: (sub?.interval as Interval | undefined) ?? null,
    status: sub?.status ?? null,
    subscriptionId: sub?.id ?? null,
    currentPeriodEnd: sub?.currentPeriodEnd ?? null,
    cancelAtPeriodEnd: sub?.cancelAtPeriodEnd ?? false,
    compUntil: comp,
  };
}

/** Month key for usage counters: "views:2026-12". */
export function usageKey(kind: "views" | "exports" | "instant", at = new Date()): string {
  return `${kind}:${at.toISOString().slice(0, 7)}`;
}

export async function getUsage(userId: string, kind: "views" | "exports" | "instant"): Promise<number> {
  const [row] = await db()
    .select({ count: schema.usageCounters.count })
    .from(schema.usageCounters)
    .where(and(eq(schema.usageCounters.userId, userId), eq(schema.usageCounters.key, usageKey(kind))))
    .limit(1);
  return row?.count ?? 0;
}

/** Atomically add one use if under `limit`; returns whether it was allowed. Infinity = always allowed (still counted). */
export async function consumeUsage(userId: string, kind: "views" | "exports" | "instant", limit: number): Promise<boolean> {
  const key = usageKey(kind);
  if (!Number.isFinite(limit)) {
    await db()
      .insert(schema.usageCounters)
      .values({ userId, key, count: 1 })
      .onConflictDoUpdate({ target: [schema.usageCounters.userId, schema.usageCounters.key], set: { count: sql`${schema.usageCounters.count} + 1`, updatedAt: new Date() } });
    return true;
  }
  if (limit <= 0) return false;
  const rows = await db()
    .insert(schema.usageCounters)
    .values({ userId, key, count: 1 })
    .onConflictDoUpdate({
      target: [schema.usageCounters.userId, schema.usageCounters.key],
      set: { count: sql`${schema.usageCounters.count} + 1`, updatedAt: new Date() },
      setWhere: sql`${schema.usageCounters.count} < ${limit}`,
    })
    .returning({ count: schema.usageCounters.count });
  return rows.length > 0;
}
