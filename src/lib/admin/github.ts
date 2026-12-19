/**
 * Deploy fallback logic for /api/hooks/github (pure, so it is unit-tested).
 *
 * Production is built on GitHub Actions (.github/workflows/deploy.yml) and uploaded to Vercel prebuilt; Vercel's own
 * git builds are off (vercel.json git.deploymentEnabled=false). GitHub sends `workflow_run` webhooks to the site, and
 * when a Deploy run on main ends without deploying — it failed, couldn't start because the monthly Actions minutes
 * are used up (the run is created and fails at once, the webhook still fires), or timed out — the route fires the
 * Vercel Deploy Hook so Vercel builds main itself. Cancelled runs were superseded by a newer push: no fallback.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export const DEPLOY_WORKFLOW = ".github/workflows/deploy.yml";
export const FALLBACK_CONCLUSIONS: ReadonlySet<string> = new Set(["failure", "startup_failure", "timed_out"]);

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
  };
}

/** A Deploy run on main that completed without deploying. */
export function shouldFallback(payload: WorkflowRunPayload): boolean {
  const run = payload.workflow_run ?? {};
  return (
    payload.action === "completed" &&
    typeof run.path === "string" &&
    run.path.startsWith(DEPLOY_WORKFLOW) &&
    run.head_branch === "main" &&
    typeof run.conclusion === "string" &&
    FALLBACK_CONCLUSIONS.has(run.conclusion)
  );
}
