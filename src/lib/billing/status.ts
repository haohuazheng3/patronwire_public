/**
 * Subscription status merging for out-of-order Stripe events (pure).
 *
 * Stripe does not guarantee delivery order: `customer.subscription.created` (incomplete) can land after
 * `customer.subscription.updated` (active), and a late `updated` can follow `deleted`. Stripe's own state machine
 * gives the rule: incomplete only ever precedes the first payment, and canceled / incomplete_expired are final.
 */
import { inArray, sql, type Column, type SQL } from "drizzle-orm";

export const TERMINAL_STATUSES = ["canceled", "incomplete_expired"] as const;

export function mergeStatus(existing: string | null | undefined, incoming: string): string {
  if (!existing) return incoming;
  if ((TERMINAL_STATUSES as readonly string[]).includes(existing)) return existing;
  if (incoming === "incomplete" && existing !== "incomplete") return existing;
  return incoming;
}

/**
 * mergeStatus as a SQL expression over the stored column, for ON CONFLICT DO UPDATE SET status = …: Postgres applies
 * the rule to the row as it is when the write lands, so two webhook handlers racing cannot undo a terminal status
 * (a read-then-write in the application could: read "active", the deletion lands, write "active" back).
 */
export function mergeStatusSql(stored: Column, incoming: string): SQL<string> {
  const next = sql`${incoming}::text`;
  return sql<string>`CASE WHEN ${inArray(stored, [...TERMINAL_STATUSES])} THEN ${stored} WHEN ${next} = 'incomplete' AND ${stored} <> 'incomplete' THEN ${stored} ELSE ${next} END`;
}
