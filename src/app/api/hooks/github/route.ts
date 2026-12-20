import { NextResponse } from "next/server";
import { env } from "@/lib/env";
import { logOps } from "@/lib/ops";
import { notifyOwner } from "@/lib/mail/send";
import { ciFailedNotice, deployVerdict, hasValidSignature, runDurationMs, type WorkflowRunPayload } from "@/lib/admin/github";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Deploy fallback (see lib/admin/github.ts). The repository webhook subscribes to `workflow_run` only and posts here
 * with an HMAC (x-hub-signature-256, GITHUB_WEBHOOK_SECRET); nothing is read or written before the signature holds.
 * For a Deploy run on main that completed:
 *  - it never got to run (startup_failure, or failed within seconds: no Actions minutes left, billing block) →
 *    POST the Vercel Deploy Hook so Vercel builds main itself. That is how a month with no minutes still deploys:
 *    the run is created and fails at once, and this webhook fires anyway;
 *  - it ran and failed (tests, type check, lint, build) → nothing is deployed and the owner is emailed with the run
 *    link. Firing the hook here would ship the commit the gate just refused, because Vercel's own build has no gate.
 */
export async function POST(req: Request) {
  const secret = env.githubWebhookSecret();
  if (!secret) return NextResponse.json({ error: "Deploy fallback not configured." }, { status: 503 });

  const body = await req.text();
  if (!hasValidSignature(body, req.headers.get("x-hub-signature-256"), secret)) {
    return NextResponse.json({ error: "Invalid signature." }, { status: 401 });
  }

  const event = req.headers.get("x-github-event");
  if (event === "ping") return NextResponse.json({ ok: true });
  if (event !== "workflow_run") return NextResponse.json({ ignored: event });

  let payload: WorkflowRunPayload;
  try {
    payload = JSON.parse(body) as WorkflowRunPayload;
  } catch {
    return NextResponse.json({ error: "Invalid JSON." }, { status: 400 });
  }
  const verdict = deployVerdict(payload);
  if (verdict === "ignore") return NextResponse.json({ ignored: true });

  const run = payload.workflow_run ?? {};
  const facts = { runId: run.id ?? null, sha: run.head_sha ?? null, conclusion: run.conclusion ?? null, url: run.html_url ?? null, durationMs: runDurationMs(payload) };

  if (verdict === "ci_failed") {
    const notice = ciFailedNotice(payload);
    await notifyOwner(notice.subject, notice.text);
    await logOps("web", "warn", `deploy failed in CI, not deployed: Deploy run ${run.id ?? "?"} ended "${run.conclusion}"`, facts);
    return NextResponse.json({ fallback: false, notified: true });
  }

  // Without the hook URL nothing can be built: say so loudly, the commit is not going out by itself.
  const hookUrl = env.vercelDeployHook();
  if (!hookUrl) {
    await notifyOwner("Deploy did not run — fallback not configured", `Deploy run ${run.id ?? "?"} on main ended "${run.conclusion}" without running, and VERCEL_DEPLOY_HOOK_URL is not set, so nothing was deployed.\n\nRun: ${run.html_url ?? "(no link in the event)"}`);
    await logOps("web", "error", `deploy fallback not configured: Deploy run ${run.id ?? "?"} ended "${run.conclusion}" without running`, facts);
    return NextResponse.json({ error: "Deploy fallback not configured." }, { status: 503 });
  }

  let status = 0;
  try {
    const res = await fetch(hookUrl, { method: "POST", signal: AbortSignal.timeout(15_000) });
    status = res.status;
  } catch (e) {
    console.error("[deploy-fallback] deploy hook request failed", e instanceof Error ? e.message : e);
  }
  const ok = status >= 200 && status < 300;
  await logOps("web", ok ? "warn" : "error", `deploy fallback: Deploy run ${run.id ?? "?"} ended "${run.conclusion}" without running, Vercel deploy hook → ${status || "no response"}`, {
    ...facts,
    hookStatus: status,
  });
  return NextResponse.json({ fallback: true, hookStatus: status }, { status: ok ? 202 : 502 });
}
