/**
 * The alert stage of the hourly collection cycle (lib/cycle.ts): match new intel_events to rules and follows, send
 * the instant alerts that are due (quiet hours, hourly caps, coalescing), send the daily / weekly digests whose local
 * hour has come, the "trial ends tomorrow" notices, and once a day the matches retention (prune.ts). Each step watches
 * the deadline and stops early; whatever is left is picked up by the next cycle (every write is idempotent). A failing
 * user never stops the cycle.
 */
import { hasDatabase } from "@/lib/db";
import { errorMessage, recordError } from "@/lib/errors";
import { logOps } from "@/lib/ops";
import { sendDigests } from "./digest";
import { sendInstantAlerts } from "./deliver";
import { runMatching, type EntitlementCache } from "./match";
import { pruneOldMatches } from "./prune";
import { sendTrialNotices } from "./trial";

export interface AlertCycleResult {
  matched: number;
  instantSent: number;
  digestsSent: number;
  errors: number;
}

/** Time split of what is left: matching may use half, instant sends up to 80 %, digests and notices the rest. */
function slice(deadline: number, share: number): number {
  const left = deadline - Date.now();
  return left <= 0 ? deadline : Date.now() + Math.floor(left * share);
}

export async function runAlertCycle(opts: { deadline: number }): Promise<AlertCycleResult> {
  const result: AlertCycleResult = { matched: 0, instantSent: 0, digestsSent: 0, errors: 0 };
  if (!hasDatabase()) return result;
  const cache: EntitlementCache = new Map();
  const started = Date.now();
  const steps: Record<string, unknown> = {};

  const step = async <T>(name: string, run: () => Promise<T>): Promise<T | null> => {
    if (Date.now() > opts.deadline) {
      steps[name] = "skipped: out of time";
      return null;
    }
    try {
      const out = await run();
      steps[name] = out;
      return out;
    } catch (e) {
      result.errors++;
      steps[name] = `failed: ${errorMessage(e)}`;
      await recordError("cron", `alerts ${name} failed: ${errorMessage(e)}`, undefined, { route: `alerts/${name}`, severity: "error" });
      return null;
    }
  };

  const match = await step("match", () => runMatching({ deadline: slice(opts.deadline, 0.5), cache }));
  if (match) result.matched = match.matched;

  const instant = await step("instant", () => sendInstantAlerts({ deadline: slice(opts.deadline, 0.6), cache }));
  if (instant) {
    result.instantSent = instant.pushed + instant.emailed;
    result.errors += instant.errors;
  }

  const digests = await step("digests", () => sendDigests({ deadline: slice(opts.deadline, 0.85), cache }));
  if (digests) {
    result.digestsSent = digests.emails;
    result.errors += digests.errors;
  }

  const trial = await step("trial", () => sendTrialNotices({ deadline: opts.deadline, cache }));
  if (trial) result.errors += trial.errors;

  // Once a day (the first cycle after 20 h): old settled matches go (prune.ts).
  await step("prune", () => pruneOldMatches({ deadline: opts.deadline }));

  const busy = result.matched || result.instantSent || result.digestsSent || result.errors;
  if (busy) await logOps("alerts", result.errors ? "warn" : "info", `alert cycle: ${result.matched} matched, ${result.instantSent} instant, ${result.digestsSent} digests`, { ...steps, ms: Date.now() - started });
  return result;
}
