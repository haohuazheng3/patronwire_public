/**
 * Account deletion on request (the privacy policy promises it within 30 days; there is no self-serve button).
 * An admin runs it from the Users panel; like every admin mutation it checks the admin session itself.
 *
 * Order, chosen so that a failure at any step leaves something an admin can simply run again:
 *  1. Every subscription Stripe has not ended yet is ended now (lib/billing cancelSubscriptionNow: no proration, no
 *     final invoice, no refund — refunds stay a human decision in Stripe). That includes the ones that grant no
 *     plan at the moment (unpaid, incomplete, paused): Stripe can still revive and bill those. If one cannot be
 *     ended (no Stripe key, the key lacks the permission, it belongs to another product), nothing is deleted and
 *     the answer is "has live subscription": an account must never be erased while it can still be charged.
 *  2. The Clerk user is deleted (sign-in gone, sessions revoked). "Already gone" counts as done. Before the rows, on
 *     purpose: if the rows went first and Clerk then failed, the person's next request would recreate an empty
 *     account with a fresh trial (lib/auth.ts ensureUser), and a retry would find no user row to work from.
 *  3. One transaction deletes every row keyed by the user id — outlets, rules, follows, alert inbox, digests, push
 *     devices, send log, deals, usage counters, the subscription mirror — and the users row itself.
 *
 * Not touched, by design: the Stripe customer with its invoices and payments (tax records, kept by Stripe); messages
 * sent through the contact and removal forms (kept under their own rules: a removal request has to stay to keep
 * being honoured); log lines and rate-limit counters that mention the account id (the daily retention removes them:
 * 30 days at most).
 * Not reachable from here: the analytics records tied to the account, which the analytics provider holds. The
 * privacy policy promises those too, so the result lists it as a step left for the admin — as it does a refund.
 *
 * An account listed in ADMIN_EMAILS is refused: deleting it would remove the owner's own way into this console.
 */
import { and, eq, notInArray } from "drizzle-orm";
import { clerkClient } from "@clerk/nextjs/server";
import { isAdminEmail } from "@/lib/auth";
import { db, schema } from "@/lib/db";
import { errorMessage } from "@/lib/errors";
import { cancelSubscriptionNow } from "@/lib/billing";
import { TERMINAL_STATUSES } from "@/lib/billing/status";
import { stripeConfigured } from "@/lib/stripe";
import { assertAdmin } from "./guard";

const s = schema;

/** Every table with a user_id column. The users row goes last, in the same transaction. */
const USER_TABLES = [
  ["profiles", s.profiles],
  ["alert_rules", s.alertRules],
  ["follows", s.follows],
  ["matches", s.matches],
  ["digests", s.digests],
  ["push_subscriptions", s.pushSubscriptions],
  ["notifications", s.notifications],
  ["deals", s.deals],
  ["usage_counters", s.usageCounters],
  ["subscriptions", s.subscriptions],
] as const;

export const DELETED_TABLES: readonly string[] = [...USER_TABLES.map(([name]) => name), "users"];

export interface LiveSubscription {
  id: string;
  plan: string;
  status: string;
}

export interface DeleteUserDeps {
  assertAdmin: () => Promise<unknown>;
  findUser: (userId: string) => Promise<{ id: string; email: string } | null>;
  isAdminAccount: (email: string) => boolean;
  /** The user's subscriptions that Stripe has not ended (any status but the terminal ones). */
  liveSubscriptions: (userId: string) => Promise<LiveSubscription[]>;
  stripeReady: () => boolean;
  /** Ends the subscription on Stripe now. "denied" / "foreign" mean nothing was changed. */
  cancelNow: (subscriptionId: string) => Promise<"canceled" | "ended" | "denied" | "foreign">;
  /** "missing" when the identity provider has no such user (deleted earlier). Throws on any other failure. */
  deleteIdentity: (userId: string) => Promise<"deleted" | "missing">;
  /** Deletes every row of the user in one transaction; rows removed per table. */
  purge: (userId: string) => Promise<Record<string, number>>;
}

export type DeleteUserResult =
  | {
      ok: true;
      userId: string;
      /** Rows removed per table. */
      deleted: Record<string, number>;
      identity: "deleted" | "missing";
      /** Subscriptions that were live and are now ended on Stripe. */
      subscriptionsEnded: string[];
      notes: string[];
    }
  | {
      ok: false;
      userId: string;
      reason: "not_found" | "email_mismatch" | "admin_account" | "has live subscription" | "identity_failed";
      detail: string;
      /** Subscriptions already ended by this call before it stopped. */
      subscriptionsEnded: string[];
    };

/** What the deletion did not do, shown to the admin afterwards. The first two are steps for a person. */
const NOTES = [
  "Analytics records tied to this account are held by the analytics provider and were not deleted: remove them there.",
  "Stripe keeps the customer, invoices and payments (tax records). No refund was issued: refund in Stripe if one is owed.",
  "Messages sent through the contact and removal forms were not touched.",
  "If a plan was ended just now, Stripe's own notice of that can arrive afterwards and write the subscription's id and final status again (no email, no name).",
  "Log lines that mention the account id are removed by the daily retention within 30 days.",
];

const defaultDeps: DeleteUserDeps = {
  assertAdmin,
  async findUser(userId) {
    const [u] = await db().select({ id: s.users.id, email: s.users.email }).from(s.users).where(eq(s.users.id, userId)).limit(1);
    return u ?? null;
  },
  isAdminAccount: (email) => isAdminEmail(email),
  liveSubscriptions: (userId) =>
    db()
      .select({ id: s.subscriptions.id, plan: s.subscriptions.plan, status: s.subscriptions.status })
      .from(s.subscriptions)
      .where(and(eq(s.subscriptions.userId, userId), notInArray(s.subscriptions.status, [...TERMINAL_STATUSES])))
      .limit(20),
  stripeReady: stripeConfigured,
  cancelNow: cancelSubscriptionNow,
  async deleteIdentity(userId) {
    try {
      const clerk = await clerkClient();
      await clerk.users.deleteUser(userId);
      return "deleted";
    } catch (e) {
      if ((e as { status?: number } | null)?.status === 404) return "missing";
      throw e;
    }
  },
  purge: (userId) =>
    db().transaction(async (tx) => {
      const out: Record<string, number> = {};
      for (const [name, table] of USER_TABLES) {
        const r = await tx.delete(table).where(eq(table.userId, userId));
        out[name] = r.rowCount ?? 0;
      }
      const u = await tx.delete(s.users).where(eq(s.users.id, userId));
      out.users = u.rowCount ?? 0;
      return out;
    }),
};

/**
 * Deletes one account and everything keyed by it. `confirmEmail`, when given, must be the account's email (the
 * console asks the admin to type it: a wrong row clicked must not erase the wrong person). Safe to run again after a
 * partial failure. Throws only for an unexpected database error or a missing admin session.
 */
export async function deleteUserData(userId: string, opts: { confirmEmail?: string } = {}, deps: DeleteUserDeps = defaultDeps): Promise<DeleteUserResult> {
  await deps.assertAdmin();
  const ended: string[] = [];
  const user = await deps.findUser(userId);
  if (!user) return { ok: false, userId, reason: "not_found", detail: "no such user", subscriptionsEnded: ended };
  if (opts.confirmEmail !== undefined && opts.confirmEmail.trim().toLowerCase() !== user.email.toLowerCase()) {
    return { ok: false, userId, reason: "email_mismatch", detail: "the typed email is not this account's email", subscriptionsEnded: ended };
  }
  if (deps.isAdminAccount(user.email)) {
    return { ok: false, userId, reason: "admin_account", detail: "this account is an admin (ADMIN_EMAILS): remove it from that list first", subscriptionsEnded: ended };
  }

  for (const sub of await deps.liveSubscriptions(userId)) {
    const blocked = (why: string): DeleteUserResult => ({
      ok: false,
      userId,
      reason: "has live subscription",
      detail: `${sub.id} (${sub.plan}, ${sub.status}) ${why} — end it in Stripe, then delete the account again`,
      subscriptionsEnded: ended,
    });
    if (!deps.stripeReady()) return blocked("could not be ended: Stripe is not configured here");
    let result: Awaited<ReturnType<DeleteUserDeps["cancelNow"]>>;
    try {
      result = await deps.cancelNow(sub.id);
    } catch (e) {
      return blocked(`could not be ended: ${errorMessage(e).slice(0, 200)}`);
    }
    if (result === "denied") return blocked("could not be ended: the Stripe key may not cancel subscriptions");
    if (result === "foreign") return blocked("is not a PatronWire subscription and was left alone");
    ended.push(sub.id);
  }

  let identity: "deleted" | "missing";
  try {
    identity = await deps.deleteIdentity(userId);
  } catch (e) {
    return { ok: false, userId, reason: "identity_failed", detail: `the sign-in could not be deleted, so no data was removed: ${errorMessage(e).slice(0, 200)}`, subscriptionsEnded: ended };
  }

  const deleted = await deps.purge(userId);
  return { ok: true, userId, deleted, identity, subscriptionsEnded: ended, notes: NOTES };
}
