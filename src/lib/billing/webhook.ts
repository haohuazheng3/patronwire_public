/**
 * The order of work for one verified Stripe event, and the owner's notice when it fails. No database or network of
 * its own: the webhook route supplies those (app/api/stripe/webhook/route.ts), tests supply fakes.
 *
 * An event id is written to stripe_events only after its handler has finished. Writing it first and deleting it on
 * failure loses the event whenever the function dies in between, or the delete itself fails: Stripe's retry then
 * finds the id, is answered 200 as a duplicate, and the work is never done. Recording last costs at most one repeat
 * of a handler (two deliveries racing, or a recording that failed), and every handler is idempotent.
 */

export interface EventLike {
  id: string;
  type: string;
}

/** "ignored": the object turned out not to be this app's (the Stripe account is shared); nothing was done. */
export type Handled = "handled" | "ignored";

export interface WebhookDeps<E extends EventLike> {
  /** Whether this event id has already been handled to the end. */
  seen(eventId: string): Promise<boolean>;
  handle(event: E): Promise<Handled>;
  /** Remember the event id (ON CONFLICT DO NOTHING). Only ever called after `handle` returned. */
  record(event: E): Promise<void>;
  /** The handler (or the duplicate check) threw: log it and tell the owner. Stripe is answered 500 and retries. */
  onFailure(event: E, error: unknown): Promise<void>;
  /** The work is done but the id could not be recorded: a redelivery would only repeat an idempotent handler. */
  onRecordFailure?(event: E, error: unknown): Promise<void>;
}

export interface WebhookReply {
  status: number;
  body: Record<string, unknown>;
}

/** Calls made on a failure path must never turn one failure into an unhandled one. */
async function quietly(fn: () => Promise<void> | undefined): Promise<void> {
  try {
    await fn();
  } catch (e) {
    console.error("[billing] webhook failure hook threw", e);
  }
}

/** Handle one event: skip a finished one, do the work, and only then record it. Never throws. */
export async function processStripeEvent<E extends EventLike>(event: E, deps: WebhookDeps<E>): Promise<WebhookReply> {
  let outcome: Handled;
  try {
    if (await deps.seen(event.id)) return { status: 200, body: { duplicate: true } };
    outcome = await deps.handle(event);
  } catch (e) {
    await quietly(() => deps.onFailure(event, e));
    return { status: 500, body: { error: "handler failed" } };
  }
  // Another app's object: nothing was done, so there is nothing to remember.
  if (outcome === "ignored") return { status: 200, body: { ignored: "other app" } };
  try {
    await deps.record(event);
  } catch (e) {
    await quietly(() => deps.onRecordFailure?.(event, e));
  }
  return { status: 200, body: { received: true } };
}

/** At most one failure email per event type in this long: Stripe retries a failing event for days. */
export const FAILURE_ALERT_EVERY_MS = 60 * 60_000;

/**
 * "May this key send now?", remembering the last time it did. Kept in the function instance's memory, so it is a
 * best effort: a second warm instance, or a cold start, can send one more. Good enough to keep a failing event's
 * retries from filling the owner's inbox; the error inbox counts every failure regardless.
 */
export function throttle(everyMs: number = FAILURE_ALERT_EVERY_MS): (key: string, now: number) => boolean {
  const last = new Map<string, number>();
  return (key, now) => {
    const at = last.get(key);
    if (at !== undefined && now - at < everyMs) return false;
    last.set(key, now);
    return true;
  };
}

const allowFailureAlert = throttle();

/**
 * Email the owner that a Stripe event could not be handled (the subject names the event type and id). Never throws:
 * it runs on the failure path, where a second error would hide the first.
 */
export async function alertWebhookFailure(
  event: EventLike,
  message: string,
  deps: { notify: (subject: string, text: string) => Promise<void>; now?: () => number; allow?: (key: string, now: number) => boolean },
): Promise<boolean> {
  try {
    const now = (deps.now ?? Date.now)();
    if (!(deps.allow ?? allowFailureAlert)(event.type, now)) return false;
    await deps.notify(
      `Stripe webhook failed: ${event.type} (${event.id})`,
      [
        `PatronWire could not handle the Stripe event ${event.id} (${event.type}).`,
        `Error: ${message.slice(0, 600)}`,
        "",
        "Stripe was answered 500 and will send the event again (for up to three days, less and less often), so this",
        "may fix itself. If it keeps failing, the person's plan here can differ from what Stripe has: check the",
        "subscription in Stripe and the error inbox in /admin. The daily billing reconciliation also repairs the mirror.",
        "",
        `Further failures of ${event.type} are not emailed for the next hour; each one is still counted in the error inbox.`,
      ].join("\n"),
    );
    return true;
  } catch (e) {
    console.error("[billing] webhook failure alert not sent", e);
    return false;
  }
}
