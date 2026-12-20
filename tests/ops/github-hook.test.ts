import { describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import {
  DEPLOY_WORKFLOW,
  NEVER_STARTED_MAX_MS,
  ciFailedNotice,
  deployVerdict,
  durationText,
  hasValidSignature,
  runDurationMs,
  shouldFallback,
  signBody,
  type WorkflowRunPayload,
} from "@/lib/admin/github";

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
  const T0 = "2026-12-19T10:00:00Z";
  const after = (ms: number) => new Date(Date.parse(T0) + ms).toISOString();
  const run = (over: Partial<NonNullable<WorkflowRunPayload["workflow_run"]>> = {}, action = "completed"): WorkflowRunPayload => ({
    action,
    workflow_run: { id: 42, path: DEPLOY_WORKFLOW, head_branch: "main", conclusion: "failure", head_sha: "abcdef0123", html_url: "https://github.com/o/r/actions/runs/42", run_started_at: T0, updated_at: after(6_000), ...over },
  });

  it("the threshold is 45 seconds", () => {
    expect(NEVER_STARTED_MAX_MS).toBe(45_000);
  });

  it("case 1 — the run could not start (startup_failure): fall back, whatever the timestamps say", () => {
    expect(deployVerdict(run({ conclusion: "startup_failure" }))).toBe("fallback");
    expect(deployVerdict(run({ conclusion: "startup_failure", run_started_at: undefined, updated_at: undefined }))).toBe("fallback");
    expect(deployVerdict(run({ conclusion: "startup_failure", updated_at: after(900_000) }))).toBe("fallback");
    expect(shouldFallback(run({ conclusion: "startup_failure" }))).toBe(true);
  });

  it("case 2 — it 'failed' within seconds (no minutes left, billing block): fall back", () => {
    expect(deployVerdict(run({ updated_at: after(3_000) }))).toBe("fallback");
    expect(deployVerdict(run({ updated_at: after(21_000) }))).toBe("fallback"); // the slowest blocked run measured
    expect(deployVerdict(run({ updated_at: after(44_999) }))).toBe("fallback");
    expect(deployVerdict(run({ conclusion: "timed_out", updated_at: after(1_000) }))).toBe("fallback");
    expect(deployVerdict(run({ updated_at: T0 }))).toBe("fallback");
    // GitHub sends the path with a ref suffix in some payloads.
    expect(shouldFallback(run({ path: `${DEPLOY_WORKFLOW}@refs/heads/main` }))).toBe(true);
  });

  it("case 3 — it ran and failed (tests, types, lint, build): never fall back, tell the owner", () => {
    expect(deployVerdict(run({ updated_at: after(45_000) }))).toBe("ci_failed");
    expect(deployVerdict(run({ updated_at: after(4 * 60_000) }))).toBe("ci_failed");
    expect(deployVerdict(run({ conclusion: "timed_out", updated_at: after(20 * 60_000) }))).toBe("ci_failed");
    expect(shouldFallback(run({ updated_at: after(4 * 60_000) }))).toBe(false);
  });

  it("a failure of unknown length counts as a real failure: the gate wins without proof that nothing ran", () => {
    expect(deployVerdict(run({ run_started_at: undefined }))).toBe("ci_failed");
    expect(deployVerdict(run({ updated_at: "not a date" }))).toBe("ci_failed");
    // Finished before it started: the clock cannot be trusted.
    expect(deployVerdict(run({ updated_at: after(-5_000) }))).toBe("ci_failed");
    expect(runDurationMs(run({ updated_at: after(-5_000) }))).toBeNull();
    expect(runDurationMs(run({ updated_at: after(61_000) }))).toBe(61_000);
  });

  it("ignores success, cancellation (superseded), other branches, other workflows and non-final events", () => {
    for (const p of [
      run({ conclusion: "success" }),
      run({ conclusion: "cancelled" }),
      run({ conclusion: "skipped" }),
      run({ conclusion: null }),
      run({ head_branch: "feature" }),
      run({ path: ".github/workflows/health.yml" }),
      run({}, "requested"),
      {},
    ]) {
      expect(deployVerdict(p)).toBe("ignore");
      expect(shouldFallback(p)).toBe(false);
    }
  });

  it("the owner notice says nothing was deployed and links the run", () => {
    const n = ciFailedNotice(run({ updated_at: after(192_000) }));
    expect(n.subject).toBe("Deploy failed in CI — not deployed");
    expect(n.text).toContain("Deploy run 42 on main (abcdef0)");
    expect(n.text).toContain('ended "failure" after 3 min 12 s');
    expect(n.text).toContain("nothing was deployed");
    expect(n.text).toContain("Run: https://github.com/o/r/actions/runs/42");
    expect(ciFailedNotice({ workflow_run: {} }).text).toContain("Run: (no link in the event)");
    expect(durationText(8_400)).toBe("8 s");
    expect(durationText(null)).toBe("an unknown time");
  });
});
