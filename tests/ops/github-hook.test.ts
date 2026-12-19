import { describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import { DEPLOY_WORKFLOW, hasValidSignature, shouldFallback, signBody, type WorkflowRunPayload } from "@/lib/admin/github";

const SECRET = "test-webhook-secret";
const body = JSON.stringify({ action: "completed", workflow_run: { id: 1 } });

describe("GitHub webhook signature (X-Hub-Signature-256)", () => {
  it("accepts GitHub's format: sha256=<hex hmac of the raw body>", () => {
    const sig = `sha256=${createHmac("sha256", SECRET).update(body).digest("hex")}`;
    expect(signBody(body, SECRET)).toBe(sig);
    expect(hasValidSignature(body, sig, SECRET)).toBe(true);
  });

  it("rejects a wrong secret, a changed body, a missing prefix and a missing header", () => {
    const sig = signBody(body, SECRET);
    expect(hasValidSignature(body, signBody(body, "other"), SECRET)).toBe(false);
    expect(hasValidSignature(body + " ", sig, SECRET)).toBe(false);
    expect(hasValidSignature(body, sig.slice("sha256=".length), SECRET)).toBe(false);
    expect(hasValidSignature(body, null, SECRET)).toBe(false);
    expect(hasValidSignature(body, "sha256=", SECRET)).toBe(false);
    expect(hasValidSignature(body, "sha1=" + "0".repeat(40), SECRET)).toBe(false);
  });

  it("never validates without a configured secret", () => {
    expect(hasValidSignature(body, signBody(body, ""), "")).toBe(false);
  });
});

describe("deploy fallback decision", () => {
  const run = (over: Partial<NonNullable<WorkflowRunPayload["workflow_run"]>> = {}, action = "completed"): WorkflowRunPayload => ({
    action,
    workflow_run: { id: 42, path: DEPLOY_WORKFLOW, head_branch: "main", conclusion: "failure", head_sha: "abc", ...over },
  });

  it("falls back when a Deploy run on main fails, cannot start (no minutes) or times out", () => {
    expect(shouldFallback(run())).toBe(true);
    expect(shouldFallback(run({ conclusion: "startup_failure" }))).toBe(true);
    expect(shouldFallback(run({ conclusion: "timed_out" }))).toBe(true);
    // GitHub sends the path with a ref suffix in some payloads.
    expect(shouldFallback(run({ path: `${DEPLOY_WORKFLOW}@refs/heads/main` }))).toBe(true);
  });

  it("does nothing for success, cancellation (superseded), other branches, other workflows or non-final events", () => {
    expect(shouldFallback(run({ conclusion: "success" }))).toBe(false);
    expect(shouldFallback(run({ conclusion: "cancelled" }))).toBe(false);
    expect(shouldFallback(run({ conclusion: "skipped" }))).toBe(false);
    expect(shouldFallback(run({ conclusion: null }))).toBe(false);
    expect(shouldFallback(run({ head_branch: "feature" }))).toBe(false);
    expect(shouldFallback(run({ path: ".github/workflows/health.yml" }))).toBe(false);
    expect(shouldFallback(run({}, "requested"))).toBe(false);
    expect(shouldFallback({})).toBe(false);
  });
});
