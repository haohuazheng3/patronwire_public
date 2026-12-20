/**
 * Deploy fallback logic for /api/hooks/github (pure, so it is unit-tested).
 *
 * Production is built on GitHub Actions (.github/workflows/deploy.yml) and uploaded to Vercel prebuilt; Vercel's own
 * git builds are off (vercel.json git.deploymentEnabled=false). GitHub sends `workflow_run` webhooks to the site.
 * The Vercel Deploy Hook (Vercel builds main itself, with no test gate) is fired only when Actions never got to run
 * the workflow: the run could not start, or it "failed" within seconds because the monthly Actions minutes are used
 * up or billing blocks the runner (the run is created and fails at once, the webhook still fires).
 *
 * A run that really ran and failed — a unit test, the type check, the lint, the build — must NOT fall back: that
 * would ship exactly the commit the gate just refused. The owner is told instead, and production keeps the previous
 * build. Cancelled runs were superseded by a newer push: nothing to do.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export const DEPLOY_WORKFLOW = ".github/workflows/deploy.yml";

/**
 * A failed run shorter than this never ran the workflow's steps. A run blocked by quota or billing ends a few
 * seconds after it is created (no runner is ever assigned); a run that reaches a real failure has to get a runner,
 * check out the repository and install dependencies first, which takes well over this even with a warm cache. So
 * below the threshold no test verdict exists and falling back loses nothing; at or above it, the failure may be the
 * gate itself and falling back would bypass it. Measured on this repository while the minutes were used up: blocked
 * runs ended 6 to 21 seconds after they started, so the line sits at 45 s, still short of checkout + install.
 */
export const NEVER_STARTED_MAX_MS = 45_000;

/** GitHub's `X-Hub-Signature-256: sha256=<hex hmac of the raw body>`, compared in constant time. */
export function hasValidSignature(body: string, signature: string | null | undefined, secret: string): boolean {
  if (!secret || !signature?.startsWith("sha256=")) return false;
  const expected = Buffer.from(`sha256=${createHmac("sha256", secret).update(body).digest("hex")}`);
  const received = Buffer.from(signature);
  return expected.length === received.length && timingSafeEqual(expected, received);
}

export function signBody(body: string, secret: string): string {
  return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

export interface WorkflowRunPayload {
  action?: string;
  workflow_run?: {
    id?: number;
    path?: string;
    head_branch?: string;
    head_sha?: string;
    conclusion?: string | null;
    html_url?: string;
    run_attempt?: number;
    /** When this attempt started (reset on a re-run). */
    run_started_at?: string;
    /** Last change of the run: for a completed run, when it finished. */
    updated_at?: string;
  };
}

/** How long the run lasted (run_started_at → updated_at), or null when the payload does not say. */
export function runDurationMs(payload: WorkflowRunPayload): number | null {
  const run = payload.workflow_run ?? {};
  const start = Date.parse(run.run_started_at ?? "");
  const end = Date.parse(run.updated_at ?? "");
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  return end - start;
}

/**
 * What a `workflow_run` event asks for:
 *  - "fallback": a Deploy run on main that Actions never really ran → fire the Vercel Deploy Hook;
 *  - "ci_failed": a Deploy run on main that ran and failed → no deploy, tell the owner;
 *  - "ignore": anything else (success, cancelled, other branches or workflows, non-final events).
 * A failure whose duration is unknown counts as "ci_failed": without proof that nothing ran, the gate wins.
 */
export type DeployVerdict = "fallback" | "ci_failed" | "ignore";

export function deployVerdict(payload: WorkflowRunPayload): DeployVerdict {
  const run = payload.workflow_run ?? {};
  if (payload.action !== "completed" || typeof run.path !== "string" || !run.path.startsWith(DEPLOY_WORKFLOW) || run.head_branch !== "main") return "ignore";
  if (run.conclusion === "startup_failure") return "fallback";
  if (run.conclusion !== "failure" && run.conclusion !== "timed_out") return "ignore";
  const ms = runDurationMs(payload);
  return ms !== null && ms < NEVER_STARTED_MAX_MS ? "fallback" : "ci_failed";
}

/** A Deploy run on main that never got to run: the only case the deploy hook is fired for. */
export function shouldFallback(payload: WorkflowRunPayload): boolean {
  return deployVerdict(payload) === "fallback";
}

/** "3 min 12 s" / "8 s" for the owner notice. */
export function durationText(ms: number | null): string {
  if (ms === null) return "an unknown time";
  const s = Math.round(ms / 1000);
  return s >= 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s} s`;
}

/** The owner notice for a run that failed in CI (nothing deployed). Pure. */
export function ciFailedNotice(payload: WorkflowRunPayload): { subject: string; text: string } {
  const run = payload.workflow_run ?? {};
  return {
    subject: "Deploy failed in CI — not deployed",
    text: [
      `Deploy run ${run.id ?? "?"} on main${run.head_sha ? ` (${run.head_sha.slice(0, 7)})` : ""} ended "${run.conclusion ?? "?"}" after ${durationText(runDurationMs(payload))}.`,
      "A test, the type check, the lint or the build failed, so nothing was deployed: production still runs the previous build.",
      "The Vercel fallback build was not started on purpose — it has no test gate and would have shipped this commit.",
      "",
      `Run: ${run.html_url ?? "(no link in the event)"}`,
    ].join("\n"),
  };
}
