import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** The watchdog reads only the object store, and a store that does not answer is a problem — never "all clear". */

const h = vi.hoisted(() => ({
  probe: vi.fn(),
  getJson: vi.fn(),
  putJson: vi.fn(),
  notifyOwner: vi.fn<(subject: string, text: string) => Promise<void>>(async () => {}),
  db: vi.fn(() => {
    throw new Error("the watchdog must never touch the database");
  }),
}));

vi.mock("@/lib/db", async () => ({ db: h.db, hasDatabase: () => true, schema: await vi.importActual("@/lib/db/schema") }));
vi.mock("@/lib/readmodel/store", () => ({ getJson: h.getJson, putJson: h.putJson, storeConfigured: () => true }));
vi.mock("@/lib/mail/send", () => ({ notifyOwner: h.notifyOwner }));
vi.mock("@/lib/admin/health", async (orig) => ({ ...(await orig<typeof import("@/lib/admin/health")>()), probeStore: h.probe }));

import { WATCHDOG_ALERTED_KEY, WATCHDOG_REPEAT_MS, alertKey, rememberAlert, shouldAlert, watchdogProblems } from "@/lib/ops/watchdog";
import { GET } from "@/app/api/cron/watchdog/route";

const NOW = Date.parse("2026-12-20T10:37:00Z");
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const fresh = { hourly: { at: ago(30), ok: true, ms: 40_000 }, daily: { at: ago(300), ok: true, ms: 90_000 }, weekly: { at: ago(3 * 24 * 60), ok: true, ms: 100_000 } };

describe("watchdogProblems", () => {
  it("all cycles fresh and ok → nothing", () => {
    expect(watchdogProblems({ ok: true, heartbeat: fresh }, NOW)).toEqual([]);
  });

  it("an unreachable store is the problem — not an empty heartbeat that looks like a fresh deployment", () => {
    const p = watchdogProblems({ ok: false, detail: "HTTP 503", heartbeat: null }, NOW);
    expect(p).toHaveLength(1);
    expect(p[0].key).toBe("store");
    expect(p[0].text).toContain("object store unreachable (HTTP 503)");
  });

  it("a store that answered with no heartbeat yet is a fresh deployment: quiet", () => {
    expect(watchdogProblems({ ok: true, heartbeat: null }, NOW)).toEqual([]);
    expect(watchdogProblems({ ok: true, heartbeat: {} }, NOW)).toEqual([]);
  });

  it("late and failed cycles, each with a key that does not change from hour to hour", () => {
    const hb = { hourly: { at: ago(151), ok: true, ms: 1 }, daily: { at: ago(600), ok: false, ms: 1 }, weekly: { at: ago(9 * 24 * 60), ok: false, ms: 1 } };
    const p = watchdogProblems({ ok: true, heartbeat: hb }, NOW);
    expect(p.map((x) => x.key)).toEqual(["late:hourly", "failed:daily", "late:weekly"]);
    expect(p[0].text).toBe("hourly cycle last ran 151 min ago (limit 150)");
    expect(p[1].text).toBe(`daily cycle finished with errors at ${hb.daily.at}`);
    // An hour later the wording differs, the identity does not.
    const later = watchdogProblems({ ok: true, heartbeat: hb }, NOW + 3_600_000);
    expect(later[0].text).toBe("hourly cycle last ran 211 min ago (limit 150)");
    expect(alertKey(later)).toBe(alertKey(p));
  });

  it("exactly at the limit is still fine; an unreadable timestamp counts as late", () => {
    expect(watchdogProblems({ ok: true, heartbeat: { hourly: { at: ago(150), ok: true, ms: 1 } } }, NOW)).toEqual([]);
    const p = watchdogProblems({ ok: true, heartbeat: { hourly: { at: "garbage", ok: true, ms: 1 } } }, NOW);
    expect(p.map((x) => x.key)).toEqual(["late:hourly"]);
  });
});

describe("repeat window", () => {
  it("the same problems are due again only after 6 hours", () => {
    expect(WATCHDOG_REPEAT_MS).toBe(6 * 3_600_000);
    expect(shouldAlert({}, "late:hourly", NOW)).toBe(true);
    expect(shouldAlert({ "late:hourly": new Date(NOW - 3_600_000).toISOString() }, "late:hourly", NOW)).toBe(false);
    expect(shouldAlert({ "late:hourly": new Date(NOW - WATCHDOG_REPEAT_MS - 1).toISOString() }, "late:hourly", NOW)).toBe(true);
    expect(shouldAlert({ "late:hourly": "garbage" }, "late:hourly", NOW)).toBe(true);
    // A different set of problems is a different notice.
    expect(shouldAlert({ "late:hourly": new Date(NOW).toISOString() }, "failed:daily|late:hourly", NOW)).toBe(true);
  });

  it("rememberAlert records the send and drops entries that no longer hold anything back", () => {
    const out = rememberAlert({ old: new Date(NOW - 7 * 3_600_000).toISOString(), recent: new Date(NOW - 3_600_000).toISOString(), junk: "x" }, "store", NOW);
    expect(out).toEqual({ recent: new Date(NOW - 3_600_000).toISOString(), store: new Date(NOW).toISOString() });
  });
});

describe("GET /api/cron/watchdog", () => {
  const call = (bearer = "cron-secret") => GET(new Request("https://patronwire.com/api/cron/watchdog", { headers: { authorization: `Bearer ${bearer}` } }));

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    vi.stubEnv("CRON_SECRET", "cron-secret");
    h.probe.mockReset();
    h.getJson.mockReset();
    h.getJson.mockResolvedValue(null);
    h.putJson.mockReset();
    h.putJson.mockResolvedValue(undefined);
    h.notifyOwner.mockClear();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it("refuses without the cron bearer", async () => {
    expect((await call("wrong")).status).toBe(401);
    expect(h.probe).not.toHaveBeenCalled();
  });

  it("quiet when everything is fresh: no email, nothing written, no database", async () => {
    h.probe.mockResolvedValue({ ok: true, detail: "40 ms", ms: 40, heartbeat: fresh });
    const res = await call();
    expect(await res.json()).toEqual({ ok: true, problems: [], heartbeat: fresh });
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(h.notifyOwner).not.toHaveBeenCalled();
    expect(h.putJson).not.toHaveBeenCalled();
    expect(h.db).not.toHaveBeenCalled();
  });

  it("store unreachable → the owner is told, even though the 'already told' record cannot be read or written", async () => {
    h.probe.mockResolvedValue({ ok: false, detail: "The operation was aborted due to timeout", ms: 6000, heartbeat: null });
    h.getJson.mockRejectedValue(new Error("store read failed"));
    h.putJson.mockRejectedValue(new Error("store PUT ops/watchdog-alerted.json: 503"));
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const res = await call();
      expect(res.status).toBe(200);
      const body = (await res.json()) as { ok: boolean; problems: string[] };
      expect(body.ok).toBe(false);
      expect(body.problems[0]).toContain("object store unreachable");
    } finally {
      quiet.mockRestore();
    }
    expect(h.notifyOwner).toHaveBeenCalledTimes(1);
    expect(h.notifyOwner.mock.calls[0][0]).toBe("Pipeline watchdog");
    expect(h.notifyOwner.mock.calls[0][1]).toContain("object store unreachable (The operation was aborted due to timeout)");
    expect(h.notifyOwner.mock.calls[0][1]).toContain("/admin");
  });

  it("a late cycle is emailed once, then held for 6 hours although its age keeps changing", async () => {
    const hb = { ...fresh, hourly: { at: ago(200), ok: true, ms: 1 } };
    h.probe.mockResolvedValue({ ok: true, ms: 40, heartbeat: hb });
    await call();
    expect(h.notifyOwner).toHaveBeenCalledTimes(1);
    expect(h.putJson).toHaveBeenCalledWith(WATCHDOG_ALERTED_KEY, { "late:hourly": new Date(NOW).toISOString() });

    // The next hour: the record is there, the wording changed ("260 min ago"), no second email.
    h.getJson.mockResolvedValue({ "late:hourly": new Date(NOW).toISOString() });
    vi.setSystemTime(NOW + 3_600_000);
    const res = await call();
    expect(((await res.json()) as { problems: string[] }).problems).toEqual(["hourly cycle last ran 260 min ago (limit 150)"]);
    expect(h.notifyOwner).toHaveBeenCalledTimes(1);

    vi.setSystemTime(NOW + WATCHDOG_REPEAT_MS + 60_000);
    await call();
    expect(h.notifyOwner).toHaveBeenCalledTimes(2);
  });
});
