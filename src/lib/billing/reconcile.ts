/**
 * Billing reconciliation: once a day the subscription mirror is checked against Stripe, so that nothing depends on
 * every webhook having arrived. Called from the daily cycle (the database is awake then anyway) and by hand
 * (scripts/reconcile.ts). Never from public traffic.
 *
 * Two passes:
 *  1. Every subscription the mirror holds as not ended is read from Stripe. A row that differs is synced
 *     (`repaired`). For a live one, the charge behind its most recent paid invoice is looked at: refunded in full
 *     or disputed, the subscription is ended exactly as the refund / dispute webhooks would have done (`revoked`,
 *     lib/billing/reversal.ts). Those two events are the ones most likely never to arrive.
 *  2. For every user with a Stripe customer, Stripe's list of their subscriptions is read; a live PatronWire one
 *     (metadata.app) the mirror has never seen — paid, but the events were lost — is synced (`repaired`).
 *
 * Rules it keeps:
 *  - The deadline: it stops between two subscriptions when time is up and remembers where (app_state), so the next
 *    run carries on from there instead of starting over and never reaching the end of a long list.
 *  - Idempotent: syncing and ending are, so a run that is cut short or repeated changes nothing twice.
 *  - One failure is counted and logged, and the pass goes on. Nothing is thrown to the caller.
 *  - Rows are read in batches by primary key; only users that have a Stripe customer are looked at.
 *  - It never ends a plan on a guess. A subscription Stripe does not know by that id is reported, not cancelled:
 *    a wrong key or account would otherwise switch every member off at once (a row that stays stale stops
 *    granting its plan by itself, lib/entitlements.ts lapsed).
 */
import type Stripe from "stripe";
import { and, asc, eq, gt, inArray, isNotNull, notInArray } from "drizzle-orm";
import { db, hasDatabase, schema } from "../db";
import { stripe, stripeConfigured } from "../stripe";
import { logOps } from "../ops";
import { recordError, errorMessage } from "../errors";
import { LIVE_STATUSES } from "../entitlements";
import { chargeReversed, isMissing, isPermissionError, syncSubscription } from "../billing";
import { customerIdOf, isOurs, subscriptionRow, type PriceLookup, type SubscriptionLike, type SubscriptionRow } from "./core";
import { mergeStatus, TERMINAL_STATUSES } from "./status";
import { reversalOf, type ChargeLike, type ReversalKind, type ReversalOptions, type ReversalOutcome } from "./reversal";

export interface ReconcileResult {
  /** Subscriptions compared with Stripe. */
  checked: number;
  /** Rows that differed from Stripe, or were missing, and were synced. */
  repaired: number;
  /** Subscriptions ended because their last payment was refunded in full or is disputed. */
  revoked: number;
  /** Subscriptions or customers that could not be checked, synced or ended. */
  errors: number;
  /** False when the deadline cut the run short; the next run carries on where this one stopped. */
  done: boolean;
}

/** The mirror's row, as far as the comparison needs it. */
export interface MirrorRow {
  id: string;
  userId: string;
  plan: string;
  interval: string;
  status: string;
  priceId: string | null;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  nextPlan: string | null;
}

/** Where a run that ran out of time stopped: the pass, and the last id it finished. */
export interface ReconcileCursor {
  phase: "mirror" | "stripe";
  after: string;
}

export type Fetched<T> =
  | { ok: true; value: T }
  /** "denied": the key may not read this. "missing": Stripe has no such object. */
  | { ok: false; why: "denied" | "missing" };

export interface LastCharge {
  charge: ChargeLike;
  /** True when Stripe itself tied the charge to this subscription (its invoice); false when it is only a charge of the same customer. */
  exact: boolean;
}

export interface ReconcileDeps {
  /** Stripe and the database are set up; without them there is nothing to reconcile. */
  configured(): boolean;
  now(): number;
  loadCursor(): Promise<ReconcileCursor | null>;
  saveCursor(cursor: ReconcileCursor | null): Promise<void>;
  /** Mirror rows that have not ended, id > after, in id order, at most `limit`. */
  openRows(after: string, limit: number): Promise<MirrorRow[]>;
  /** Users with a Stripe customer, id > after, in id order, at most `limit`, each with the subscription ids the mirror already has for them. */
  customers(after: string, limit: number): Promise<{ userId: string; customerId: string; known: string[] }[]>;
  fetchSubscription(id: string): Promise<Fetched<SubscriptionLike>>;
  /** The customer's subscriptions on Stripe that have not been cancelled. */
  listSubscriptions(customerId: string): Promise<Fetched<SubscriptionLike[]>>;
  sync(sub: SubscriptionLike): Promise<{ ok: boolean; reason?: string }>;
  /** The charge that paid for the subscription last: null when there is none, undefined when Stripe will not say. */
  lastCharge(sub: SubscriptionLike): Promise<LastCharge | null | undefined>;
  reverse(charge: ChargeLike, kind: ReversalKind, opts: ReversalOptions): Promise<ReversalOutcome>;
  log(level: "info" | "warn", message: string, data: Record<string, unknown>): Promise<void>;
  /** A failure for the error inbox. */
  fail(message: string, data: Record<string, unknown>): Promise<void>;
  /** Price → plan lookup for mapping a Stripe subscription (the configured price ids by default). */
  lookup?: PriceLookup;
}

const BATCH = 50;
const isLive = (status: string): boolean => (LIVE_STATUSES as readonly string[]).includes(status);

/**
 * Whether the mirror's row says something else than Stripe does now. The status is compared the way a sync would
 * write it (lib/billing/status.ts mergeStatus), so a row that a sync would leave alone is not counted as repaired
 * day after day.
 */
export function mirrorDiffers(local: MirrorRow, fresh: SubscriptionRow): boolean {
  return (
    local.userId !== fresh.userId ||
    local.plan !== fresh.plan ||
    local.interval !== fresh.interval ||
    local.status !== mergeStatus(local.status, fresh.status) ||
    (local.priceId ?? null) !== (fresh.priceId ?? null) ||
    (local.currentPeriodEnd?.getTime() ?? null) !== (fresh.currentPeriodEnd?.getTime() ?? null) ||
    local.cancelAtPeriodEnd !== fresh.cancelAtPeriodEnd ||
    (local.nextPlan ?? null) !== (fresh.nextPlan ?? null)
  );
}

/**
 * Compare the subscription mirror with Stripe and repair it (see the file comment). `deadline` is a millisecond
 * timestamp: the run stops between two subscriptions once it has passed. Never throws.
 */
export async function reconcileBilling(opts: { deadline: number }, deps: ReconcileDeps = liveReconcileDeps()): Promise<ReconcileResult> {
  const out: ReconcileResult = { checked: 0, repaired: 0, revoked: 0, errors: 0, done: false };
  if (!deps.configured()) return { ...out, done: true };
  const timeUp = () => deps.now() >= opts.deadline;
  const failed = async (message: string, data: Record<string, unknown>) => {
    out.errors++;
    try {
      await deps.fail(message, data);
    } catch {
      /* the count is kept even when the report is not */
    }
  };

  try {
    out.done = await run(deps, out, timeUp, failed);
  } catch (e) {
    // Reading a batch or the cursor failed (the database, not one subscription): stop here, try again next run.
    await failed(`billing reconciliation stopped: ${errorMessage(e)}`, {});
  }
  try {
    await deps.log(out.errors > 0 ? "warn" : "info", "billing reconciliation", { ...out });
  } catch {
    /* logging never fails the run */
  }
  return out;
}

type Fail = (message: string, data: Record<string, unknown>) => Promise<void>;

/** Both passes, from wherever the last run stopped. True when the end was reached, false when time ran out. */
async function run(deps: ReconcileDeps, out: ReconcileResult, timeUp: () => boolean, failed: Fail): Promise<boolean> {
  let cursor: ReconcileCursor = (await deps.loadCursor()) ?? { phase: "mirror", after: "" };
  if (cursor.phase === "mirror") {
    const stoppedAt = await mirrorPass(cursor.after, deps, out, timeUp, failed);
    if (stoppedAt !== null) {
      await deps.saveCursor({ phase: "mirror", after: stoppedAt });
      return false;
    }
    cursor = { phase: "stripe", after: "" };
  }
  const stoppedAt = await stripePass(cursor.after, deps, out, timeUp, failed);
  if (stoppedAt !== null) {
    await deps.saveCursor({ phase: "stripe", after: stoppedAt });
    return false;
  }
  await deps.saveCursor(null);
  return true;
}

/** Pass 1. Returns null when it reached the end, else the id to carry on after. */
async function mirrorPass(start: string, deps: ReconcileDeps, out: ReconcileResult, timeUp: () => boolean, failed: Fail): Promise<string | null> {
  let after = start;
  for (;;) {
    if (timeUp()) return after;
    const rows = await deps.openRows(after, BATCH);
    for (const row of rows) {
      if (timeUp()) return after;
      try {
        const went = await checkRow(row, deps, out, failed);
        // The key may not read subscriptions at all: every other row would fail the same way.
        if (went === "denied") return null;
      } catch (e) {
        await failed(`billing reconciliation: subscription ${row.id}: ${errorMessage(e)}`, { subscriptionId: row.id, userId: row.userId });
      }
      after = row.id;
    }
    if (rows.length < BATCH) return null;
  }
}

async function checkRow(row: MirrorRow, deps: ReconcileDeps, out: ReconcileResult, failed: Fail): Promise<"ok" | "denied"> {
  const got = await deps.fetchSubscription(row.id);
  if (!got.ok) {
    if (got.why === "denied") {
      await failed("billing reconciliation: the Stripe key may not read subscriptions, so the mirror cannot be checked", {});
      return "denied";
    }
    await failed(`billing reconciliation: subscription ${row.id} is ${row.status} here but Stripe does not know it`, { subscriptionId: row.id, userId: row.userId });
    return "ok";
  }
  out.checked++;
  const sub = got.value;
  const mapped = subscriptionRow(sub, deps.lookup);
  if (!mapped.ok) {
    await failed(`billing reconciliation: subscription ${row.id} no longer maps to a plan (${mapped.reason})`, { subscriptionId: row.id, userId: row.userId });
    return "ok";
  }
  if (mirrorDiffers(row, mapped.row)) {
    const synced = await deps.sync(sub);
    if (!synced.ok) {
      await failed(`billing reconciliation: subscription ${row.id} could not be synced (${synced.reason ?? "unknown"})`, { subscriptionId: row.id, userId: row.userId });
      return "ok";
    }
    out.repaired++;
    await deps.log("warn", "billing reconciliation: the mirror differed from Stripe and was repaired", {
      subscriptionId: row.id,
      userId: row.userId,
      was: row.status,
      now: mergeStatus(row.status, mapped.row.status),
    });
  }
  // Only a subscription that grants a plan has anything to take back.
  if (!isLive(mergeStatus(row.status, mapped.row.status))) return "ok";
  const last = await deps.lastCharge(sub);
  if (!last) return "ok";
  const kind = reversalOf(last.charge);
  if (!kind) return "ok";
  const outcome = await deps.reverse(last.charge, kind, { quiet: true, ...(last.exact ? { subscriptionId: sub.id } : {}) });
  if (outcome.result === "revoked") out.revoked++;
  // Refunded or disputed, still granting the plan, and the site could not end it: someone has to.
  else if (outcome.result === "manual") await failed(`billing reconciliation: subscription ${row.id} has a ${kind} but could not be cancelled`, { subscriptionId: row.id, userId: row.userId, chargeId: last.charge.id });
  return "ok";
}

/** Pass 2. Returns null when it reached the end, else the user id to carry on after. */
async function stripePass(start: string, deps: ReconcileDeps, out: ReconcileResult, timeUp: () => boolean, failed: Fail): Promise<string | null> {
  let after = start;
  for (;;) {
    if (timeUp()) return after;
    const batch = await deps.customers(after, BATCH);
    for (const c of batch) {
      if (timeUp()) return after;
      try {
        const got = await deps.listSubscriptions(c.customerId);
        if (!got.ok) {
          if (got.why === "denied") {
            await failed("billing reconciliation: the Stripe key may not list subscriptions, so paid ones missing from the mirror cannot be found", {});
            return null;
          }
          // The stored customer is gone on Stripe (deleted, or a test-mode id): nothing can be paid on it.
        } else {
          const known = new Set(c.known);
          for (const sub of got.value) {
            if (!isOurs(sub) || known.has(sub.id) || !isLive(sub.status)) continue;
            out.checked++;
            const synced = await deps.sync(sub);
            if (synced.ok) {
              out.repaired++;
              await deps.log("warn", "billing reconciliation: a paid subscription was missing from the mirror and was added", { subscriptionId: sub.id, userId: c.userId });
            } else {
              await failed(`billing reconciliation: subscription ${sub.id} is live on Stripe but could not be mirrored (${synced.reason ?? "unknown"})`, { subscriptionId: sub.id, userId: c.userId });
            }
          }
        }
      } catch (e) {
        await failed(`billing reconciliation: customer of user ${c.userId}: ${errorMessage(e)}`, { userId: c.userId });
      }
      after = c.userId;
    }
    if (batch.length < BATCH) return null;
  }
}

/* ------------------------------------------------------------------ Stripe and Postgres */

const CURSOR_KEY = "billing_reconcile_cursor";

/** The charge that paid the subscription's most recent paid invoice, or null (a $0 invoice has none). Needs "Invoices Read". */
async function chargeOfLastPaidInvoice(subscriptionId: string): Promise<ChargeLike | null> {
  const s = stripe();
  const invoices = await s.invoices.list({ subscription: subscriptionId, status: "paid", limit: 1, expand: ["data.payments"] });
  const payments = invoices.data[0]?.payments?.data ?? [];
  const ref = (payments.find((p) => p.status === "paid") ?? payments[0])?.payment;
  if (!ref) return null;
  if (ref.charge) return typeof ref.charge === "string" ? s.charges.retrieve(ref.charge) : ref.charge;
  const pi = typeof ref.payment_intent === "string" ? ref.payment_intent : (ref.payment_intent?.id ?? null);
  if (!pi) return null;
  const charges = await s.charges.list({ payment_intent: pi, limit: 5 });
  return charges.data.find((c) => c.paid) ?? null;
}

/**
 * Without invoices: a refunded or disputed charge of the same customer made since the subscription's current
 * period began (its last payment is in there). Which subscription it paid for is then matched from our own rows
 * (lib/billing/reversal.ts chargeOwner), and nothing is ended unless exactly one fits.
 */
async function reversedChargeOfCustomer(sub: SubscriptionLike): Promise<ChargeLike | null> {
  const customerId = customerIdOf(sub);
  if (!customerId) return null;
  const periodStart = (sub as Stripe.Subscription).items?.data?.[0]?.current_period_start;
  const charges = await stripe().charges.list({ customer: customerId, limit: 10, ...(periodStart ? { created: { gte: periodStart - 3600 } } : {}) });
  return charges.data.find((c) => c.paid && reversalOf(c) !== null) ?? null;
}

async function fetched<T>(read: () => Promise<T>): Promise<Fetched<T>> {
  try {
    return { ok: true, value: await read() };
  } catch (e) {
    if (isPermissionError(e)) return { ok: false, why: "denied" };
    if (isMissing(e)) return { ok: false, why: "missing" };
    throw e;
  }
}

/** The real thing: Stripe through lib/stripe.ts, the mirror in Postgres, the cursor in app_state. */
export function liveReconcileDeps(): ReconcileDeps {
  // Where the last charge is read from. It steps down once per run when Stripe refuses, instead of asking again
  // for every subscription: invoices (exact) → the customer's charges (matched from our rows) → not at all.
  let chargeSource: "invoice" | "customer" | "none" = "invoice";
  return {
    configured: () => stripeConfigured() && hasDatabase(),
    now: () => Date.now(),
    loadCursor: async () => {
      const [row] = await db().select({ value: schema.appState.value }).from(schema.appState).where(eq(schema.appState.key, CURSOR_KEY)).limit(1);
      const v = row?.value as Partial<ReconcileCursor> | null | undefined;
      return v && (v.phase === "mirror" || v.phase === "stripe") && typeof v.after === "string" ? { phase: v.phase, after: v.after } : null;
    },
    saveCursor: async (cursor) => {
      if (!cursor) {
        await db().delete(schema.appState).where(eq(schema.appState.key, CURSOR_KEY));
        return;
      }
      await db()
        .insert(schema.appState)
        .values({ key: CURSOR_KEY, value: cursor })
        .onConflictDoUpdate({ target: schema.appState.key, set: { value: cursor, updatedAt: new Date() } });
    },
    openRows: (after, limit) =>
      db()
        .select({
          id: schema.subscriptions.id,
          userId: schema.subscriptions.userId,
          plan: schema.subscriptions.plan,
          interval: schema.subscriptions.interval,
          status: schema.subscriptions.status,
          priceId: schema.subscriptions.priceId,
          currentPeriodEnd: schema.subscriptions.currentPeriodEnd,
          cancelAtPeriodEnd: schema.subscriptions.cancelAtPeriodEnd,
          nextPlan: schema.subscriptions.nextPlan,
        })
        .from(schema.subscriptions)
        .where(and(notInArray(schema.subscriptions.status, [...TERMINAL_STATUSES]), gt(schema.subscriptions.id, after)))
        .orderBy(asc(schema.subscriptions.id))
        .limit(limit),
    customers: async (after, limit) => {
      const users = await db()
        .select({ userId: schema.users.id, customerId: schema.users.stripeCustomerId })
        .from(schema.users)
        .where(and(isNotNull(schema.users.stripeCustomerId), gt(schema.users.id, after)))
        .orderBy(asc(schema.users.id))
        .limit(limit);
      if (users.length === 0) return [];
      const subs = await db()
        .select({ id: schema.subscriptions.id, userId: schema.subscriptions.userId })
        .from(schema.subscriptions)
        .where(inArray(schema.subscriptions.userId, users.map((u) => u.userId)));
      const known = new Map<string, string[]>();
      for (const s of subs) known.set(s.userId, [...(known.get(s.userId) ?? []), s.id]);
      return users.flatMap((u) => (u.customerId ? [{ userId: u.userId, customerId: u.customerId, known: known.get(u.userId) ?? [] }] : []));
    },
    fetchSubscription: (id) => fetched<SubscriptionLike>(() => stripe().subscriptions.retrieve(id)),
    listSubscriptions: (customerId) => fetched<SubscriptionLike[]>(async () => (await stripe().subscriptions.list({ customer: customerId, limit: 20 })).data),
    sync: (sub) => syncSubscription(sub as Stripe.Subscription),
    lastCharge: async (sub) => {
      if (chargeSource === "invoice") {
        try {
          const charge = await chargeOfLastPaidInvoice(sub.id);
          return charge ? { charge, exact: true } : null;
        } catch (e) {
          if (!isPermissionError(e)) throw e;
          chargeSource = "customer";
          await logOps("billing", "info", "billing reconciliation: the Stripe key may not read invoices; refunds and disputes are looked up among each customer's charges instead", {});
        }
      }
      if (chargeSource === "customer") {
        try {
          const charge = await reversedChargeOfCustomer(sub);
          return charge ? { charge, exact: false } : null;
        } catch (e) {
          if (!isPermissionError(e)) throw e;
          chargeSource = "none";
          await recordError("cron", "billing reconciliation: the Stripe key may read neither invoices nor charges, so refunds and disputes are not checked", {}, { route: "billing", severity: "warn" });
        }
      }
      return undefined;
    },
    reverse: (charge, kind, opts) => chargeReversed(charge, kind, opts),
    log: (level, message, data) => logOps("billing", level, message, data),
    fail: (message, data) => recordError("cron", message, data, { route: "billing" }),
  };
}
