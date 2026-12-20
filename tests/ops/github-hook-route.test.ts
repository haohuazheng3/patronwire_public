import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * /api/hooks/github end to end: the Vercel deploy hook is fired only for a run that never ran; a run that ran and
 * failed deploys nothing and emails the owner; an unsigned request does neither.
 */

const h = vi.hoisted(() => ({ notifyOwner: vi.fn(async () => {}), logOps: vi.fn(async () => {}) }));

vi.mock("@/lib/mail/send", () => ({ notifyOwner: h.notifyOwner }));
vi.mock("@/lib/ops", () => ({ logOps: h.logOps }));

import { DEPLOY_WORKFLOW, signBody } from "@/lib/admin/github";
import { POST } from "@/app/api/hooks/github/route";

const SECRET = "hook-secret-for-tests";
const HOOK = "https://api.vercel.com/v1/integrations/deploy/prj_x/hook_y";
const T0 = Date.parse("2026-12-19T10:00:00Z");

function payload(conclusion: string, durationMs: number | null, over: Record<string, unknown> = {}) {
  return {
    action: "completed",
    workflow_run: {
      id: 77,
      path: DEPLOY_WORKFLOW,
      head_branch: "main",
      head_sha: "0123456789abcdef",
      conclusion,
      html_url: "https://github.com/o/r/actions/runs/77",
      ...(durationMs === null ? {} : { run_started_at: new Date(T0).toISOString(), updated_at: new Date(T0 + durationMs).toISOString() }),
      ...over,
    },
  };
}

function post(body: unknown, opts: { sign?: string | false; event?: string } = {}) {
  const raw = JSON.stringify(body);
  const headers: Record<string, string> = { "x-github-event": opts.event ?? "workflow_run", "content-type": "application/json" };
  if (opts.sign !== false) headers["x-hub-signature-256"] = signBody(raw, opts.sign ?? SECRET);
  return POST(new Request("https://patronwire.com/api/hooks/github", { method: "POST", headers, body: raw }));
}

const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => new Response("{}", { status: 201 }));

beforeEach(() => {
  h.notifyOwner.mockClear();
  h.logOps.mockClear();
  fetchMock.mockClear();
  fetchMock.mockImplementation(async () => new Response("{}", { status: 201 }));
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("GITHUB_WEBHOOK_SECRET", SECRET);
  vi.stubEnv("VERCEL_DEPLOY_HOOK_URL", HOOK);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("POST /api/hooks/github", () => {
  it("startup_failure → fires the deploy hook, no CI-failure email", async () => {
    const res = await post(payload("startup_failure", null));
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ fallback: true, hookStatus: 201 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(HOOK);
    expect(fetchMock.mock.calls[0][1]?.method).toBe("POST");
    expect(h.notifyOwner).not.toHaveBeenCalled();
  });

  it("failure after 5 seconds (the run never got a runner) → fires the deploy hook", async () => {
    const res = await post(payload("failure", 5_000));
    expect(res.status).toBe(202);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(h.notifyOwner).not.toHaveBeenCalled();
  });

  it("failure after 4 minutes (the gate refused the commit) → no deploy, owner emailed with the run link", async () => {
    const res = await post(payload("failure", 240_000));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ fallback: false, notified: true });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.notifyOwner).toHaveBeenCalledTimes(1);
    const [subject, text] = h.notifyOwner.mock.calls[0] as unknown as [string, string];
    expect(subject).toBe("Deploy failed in CI — not deployed");
    expect(text).toContain("https://github.com/o/r/actions/runs/77");
  });

  it("a failure with no timestamps is treated as a real failure", async () => {
    const res = await post(payload("failure", null));
    expect(await res.json()).toEqual({ fallback: false, notified: true });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("the CI-failure email does not depend on the deploy hook being configured", async () => {
    vi.stubEnv("VERCEL_DEPLOY_HOOK_URL", "");
    const res = await post(payload("failure", 240_000));
    expect(res.status).toBe(200);
    expect(h.notifyOwner).toHaveBeenCalledTimes(1);
  });

  it("a run that never ran with no deploy hook configured → 503 and the owner is told nothing was deployed", async () => {
    vi.stubEnv("VERCEL_DEPLOY_HOOK_URL", "");
    const res = await post(payload("startup_failure", null));
    expect(res.status).toBe(503);
    expect(fetchMock).not.toHaveBeenCalled();
    expect((h.notifyOwner.mock.calls[0] as unknown as [string])[0]).toBe("Deploy did not run — fallback not configured");
  });

  it("the hook answering badly → 502", async () => {
    fetchMock.mockImplementation(async () => new Response("no", { status: 500 }));
    expect((await post(payload("startup_failure", null))).status).toBe(502);
    fetchMock.mockImplementation(async () => {
      throw new Error("network");
    });
    const res = await post(payload("startup_failure", null));
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ fallback: true, hookStatus: 0 });
  });

  it("success, cancelled, other branches and other events do nothing", async () => {
    for (const p of [payload("success", 200_000), payload("cancelled", 4_000), payload("failure", 4_000, { head_branch: "feature" })]) {
      expect(await (await post(p)).json()).toEqual({ ignored: true });
    }
    expect(await (await post({ zen: "x" }, { event: "ping" })).json()).toEqual({ ok: true });
    expect(await (await post(payload("failure", 4_000), { event: "push" })).json()).toEqual({ ignored: "push" });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.notifyOwner).not.toHaveBeenCalled();
  });

  it("refuses a missing or wrong signature before doing anything", async () => {
    expect((await post(payload("startup_failure", null), { sign: false })).status).toBe(401);
    expect((await post(payload("failure", 240_000), { sign: "someone-else" })).status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.notifyOwner).not.toHaveBeenCalled();
    expect(h.logOps).not.toHaveBeenCalled();
  });

  it("answers 503 without a configured secret", async () => {
    vi.stubEnv("GITHUB_WEBHOOK_SECRET", "");
    expect((await post(payload("startup_failure", null))).status).toBe(503);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
