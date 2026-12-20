/**
 * Write-backs: what the alert engine saves once something has left for a member (a push, an email), and the claims it
 * gives back when nothing left.
 *
 * A send cannot be taken back, so the write that records it must neither undo it nor hide its own failure:
 *  - it is tried again (a dropped connection, a compute that is still waking: over within a second or two);
 *  - if it still fails it is filed in the error inbox under its own message and the caller is told. It is never
 *    thrown: an exception after a send unwinds into the caller's "nothing was sent" path, which queues the alert
 *    again, and a swallowed one leaves a row waiting with nobody the wiser.
 * A write passed here is repeated as it is: an attempt whose answer was lost may have gone through. An UPDATE to a
 * fixed value or a DELETE by id does not mind; for an INSERT the caller passes `delaysMs: []` unless a second copy of
 * the rows is the lesser harm.
 */
import { errorMessage, recordError } from "@/lib/errors";

/** Pauses between attempts: three tries within about a second. */
export const WRITE_BACK_DELAYS_MS: readonly number[] = [200, 800];

export interface WriteBackOptions {
  /** Error inbox route, e.g. "alerts/instant". */
  route: string;
  sample?: Record<string, unknown>;
  delaysMs?: readonly number[];
  sleep?: (ms: number) => Promise<void>;
  record?: typeof recordError;
}

/**
 * Runs `run` until it succeeds or the attempts are used up. True when it went through. `what` names the state the
 * failure leaves behind ("instant alerts sent but not marked sent"): it is the error inbox's message.
 */
export async function writeBack(what: string, run: () => PromiseLike<unknown>, opts: WriteBackOptions): Promise<boolean> {
  const delays = opts.delaysMs ?? WRITE_BACK_DELAYS_MS;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let last: unknown;
  for (let attempt = 0; attempt <= delays.length; attempt++) {
    try {
      await run();
      return true;
    } catch (e) {
      last = e;
      if (attempt < delays.length) await sleep(delays[attempt]);
    }
  }
  try {
    await (opts.record ?? recordError)("cron", `${what}: ${errorMessage(last)}`, { ...opts.sample, attempts: delays.length + 1 }, { route: opts.route });
  } catch {
    /* the error inbox is the same database: the console line recordError printed is what is left */
  }
  return false;
}

/**
 * A delivery failed part-way. Of the matches it had claimed, only those nothing reached may be queued again; the ones
 * a push or an email did reach are closed as sent, whatever went wrong afterwards.
 */
export function splitClaimed(claimed: readonly number[], delivered: ReadonlySet<number>): { requeue: number[]; close: number[] } {
  return { requeue: claimed.filter((id) => !delivered.has(id)), close: claimed.filter((id) => delivered.has(id)) };
}
