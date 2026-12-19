import { NextResponse } from "next/server";
import { env } from "@/lib/env";
import { logOps } from "@/lib/ops";
import { hasValidSignature, shouldFallback, type WorkflowRunPayload } from "@/lib/admin/github";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Deploy fallback (see lib/admin/github.ts). The repository webhook subscribes to `workflow_run` only and posts here
 * with an HMAC (x-hub-signature-256, GITHUB_WEBHOOK_SECRET). A Deploy run on main that ends failure /
 * startup_failure / timed_out → POST the Vercel Deploy Hook so Vercel builds main itself. That is how a month with
 * no Actions minutes left still deploys: the run is created and fails at once, and this webhook fires anyway.
 */
export async function POST(req: Request) {
  const secret = env.githubWebhookSecret();
  const hookUrl = env.vercelDeployHook();
  if (!secret || !hookUrl) return NextResponse.json({ error: "Deploy fallback not configured." }, { status: 503 });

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
  if (!shouldFallback(payload)) return NextResponse.json({ ignored: true });

  const run = payload.workflow_run ?? {};
  let status = 0;
  try {
    const res = await fetch(hookUrl, { method: "POST", signal: AbortSignal.timeout(15_000) });
    status = res.status;
  } catch (e) {
    console.error("[deploy-fallback] deploy hook request failed", e instanceof Error ? e.message : e);
  }
  const ok = status >= 200 && status < 300;
  await logOps("web", ok ? "warn" : "error", `deploy fallback: Deploy run ${run.id ?? "?"} ended "${run.conclusion}", Vercel deploy hook → ${status || "no response"}`, {
    runId: run.id ?? null,
    sha: run.head_sha ?? null,
    conclusion: run.conclusion ?? null,
    url: run.html_url ?? null,
    hookStatus: status,
  });
  return NextResponse.json({ fallback: true, hookStatus: status }, { status: ok ? 202 : 502 });
}
