import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * New error → one owner email. The decision logic runs against an in-memory stand-in for the two tables that
 * mirrors the SQL's rules (claim once; re-arm on resolve; at most one report per fingerprint per repeat window).
 */

import { PgDialect } from "drizzle-orm/pg-core";
import {
  ALERT_STATE_PREFIX,
  LOOKBACK_MS,
  MAX_PER_EMAIL,
  REPEAT_AFTER_MS,
  alertNewErrors,
  alertStateKey,
  errorAlertEmail,
  rowDate,
  type AlertCandidate,
  type ErrorAlertDeps,
} from "@/lib/admin/errorAlerts";

const T0 = Date.parse("2026-12-19T10:07:00.000Z");
const HOUR = 3_600_000;

interface Group {
  fingerprint: string;
  source: string;
  severity: "error" | "warn";
  route: string | null;
  message: string;
  count: number;
  firstSeenAt: number;
  lastSeenAt: number;
  resolvedAt: number | null;
}
interface State {
  rearmed: boolean;
  retry: boolean;
  updatedAt: number;
}

/** error_groups + the err_alert:* rows of app_state, with the same rules as the SQL in lib/admin/errorAlerts.ts. */
function world() {
  const groups = new Map<string, Group>();
  const state = new Map<string, State>();
  const sent: { subject: string; text: string }[] = [];
  const w = {
    groups,
    state,
    sent,
    configured: true,
    sendOk: true as boolean | "throw" | "hang",
    /** recordError / the buffer fold: a new group, or one more occurrence (which reopens a resolved group). */
    seen(fp: string, at: number, over: Partial<Group> = {}) {
      const g = groups.get(fp);
      if (g) Object.assign(g, { count: g.count + 1, lastSeenAt: at, resolvedAt: null }, over);
      else groups.set(fp, { fingerprint: fp, source: "server", severity: "error", route: "/api/me", message: `boom ${fp}`, count: 1, firstSeenAt: at, lastSeenAt: at, resolvedAt: null, ...over });
    },
    /** The admin's Resolve button: resolved_at set, the alert row re-armed (its time untouched). */
    resolve(fp: string, at: number) {
      const g = groups.get(fp);
      if (g) g.resolvedAt = at;
      const s = state.get(fp);
      if (s) s.rearmed = true;
    },
    deps: {} as ErrorAlertDeps,
  };
  const eligible = (s: State | undefined, now: number) => !s || (s.rearmed && s.updatedAt < now - REPEAT_AFTER_MS);
  w.deps = {
    configured: () => w.configured,
    async candidates(now, limit) {
      return [...groups.values()]
        .filter((g) => g.resolvedAt === null && g.severity !== "warn" && g.lastSeenAt > now - LOOKBACK_MS && eligible(state.get(g.fingerprint), now))
        .sort((a, b) => b.lastSeenAt - a.lastSeenAt)
        .slice(0, limit)
        .map((g): AlertCandidate => {
          const s = state.get(g.fingerprint);
          return { fingerprint: g.fingerprint, source: g.source, route: g.route, message: g.message, count: g.count, firstSeenAt: new Date(g.firstSeenAt), lastSeenAt: new Date(g.lastSeenAt), reopened: Boolean(s && !s.retry) };
        });
    },
    async claim(fps, now) {
      const won: string[] = [];
      for (const fp of fps) {
        if (!eligible(state.get(fp), now)) continue;
        state.set(fp, { rearmed: false, retry: false, updatedAt: now });
        won.push(fp);
      }
      return won;
    },
    async release(released, now) {
      for (const g of released) state.set(g.fingerprint, { rearmed: true, retry: !g.reopened, updatedAt: now - REPEAT_AFTER_MS - 60_000 });
    },
    async prune() {
      for (const fp of [...state.keys()]) if (!groups.has(fp)) state.delete(fp);
    },
    async send(subject, text) {
      if (w.sendOk === "throw") throw new Error("mail provider down");
      if (w.sendOk === "hang") return new Promise<boolean>(() => {});
      if (!w.sendOk) return false;
      sent.push({ subject, text });
      return true;
    },
    site: () => "https://patronwire.com/",
  };
  return w;
}

const run = (w: ReturnType<typeof world>, now: number, budgetMs = 30_000) => alertNewErrors({ deadline: Date.now() + budgetMs, now }, w.deps);

describe("errorAlertEmail", () => {
  const g = (over: Partial<AlertCandidate> = {}): AlertCandidate => ({
    fingerprint: "a".repeat(40),
    source: "cron",
    route: "/api/cron/hourly",
    message: "ingest hourly: connect ETIMEDOUT",
    count: 3,
    firstSeenAt: new Date(T0 - HOUR),
    lastSeenAt: new Date(T0),
    reopened: false,
    ...over,
  });

  it("subject counts the groups; the body carries source, route, message, count and the admin links", () => {
    const mail = errorAlertEmail([g(), g({ source: "client", route: null, message: "TypeError: x is undefined", count: 41, reopened: true })], { site: "https://patronwire.com/" });
    expect(mail.subject).toBe("New errors (2)");
    expect(mail.text).toContain("2 error groups to look at (1 new, 1 back after being resolved).");
    expect(mail.text).toContain("1. [cron] /api/cron/hourly — ingest hourly: connect ETIMEDOUT");
    expect(mail.text).toContain("seen 3× · first 2026-12-19 09:07 UTC · last 2026-12-19 10:07 UTC");
    expect(mail.text).toContain("2. [client] (no route) — TypeError: x is undefined (back after being resolved)");
    expect(mail.text).toContain("seen 41×");
    expect(mail.text).toContain("Console: https://patronwire.com/admin\n");
    expect(mail.text).toContain("Error inbox: https://patronwire.com/admin/errors");
    expect(mail.text).not.toContain("More are waiting");
  });

  it("one group: singular wording; long or multi-line messages are flattened and cut", () => {
    const mail = errorAlertEmail([g({ message: `first line\n   second line ${"x".repeat(500)}` })], { site: "https://patronwire.com", more: true });
    expect(mail.subject).toBe("New errors (1)");
    expect(mail.text).toContain("1 error group to look at (1 new).");
    const line = mail.text.split("\n").find((l) => l.startsWith("1. "))!;
    expect(line).toContain("first line second line");
    expect(line.length).toBeLessThan(260);
    expect(line.endsWith("…")).toBe(true);
    expect(mail.text).toContain("More are waiting");
  });
});

describe("rowDate (raw rows carry timestamps as strings)", () => {
  it("reads Date, ISO string and Postgres text timestamps; anything else is null", () => {
    expect(rowDate(new Date("2026-12-20T20:46:09.944Z"))?.toISOString()).toBe("2026-12-20T20:46:09.944Z");
    expect(rowDate("2026-12-20T20:46:09.944Z")?.toISOString()).toBe("2026-12-20T20:46:09.944Z");
    expect(rowDate("2026-12-20 20:46:09.944+00")?.toISOString()).toBe("2026-12-20T20:46:09.944Z");
    for (const v of [null, undefined, "", "not a date", {}]) expect(rowDate(v)).toBeNull();
  });

  it("the email shows the times instead of \"unknown\"", () => {
    const g = { fingerprint: "f", source: "client", route: "/x", message: "m", count: 1, firstSeenAt: rowDate("2026-12-20T20:46:09.944Z"), lastSeenAt: rowDate("2026-12-20 20:50:00+00"), reopened: false };
    const { text } = errorAlertEmail([g], { site: "https://patronwire.com" });
    expect(text).toContain("first 2026-12-20 20:46 UTC · last 2026-12-20 20:50 UTC");
    expect(text).not.toContain("unknown");
  });
});

describe("alertNewErrors", () => {
  let w: ReturnType<typeof world>;
  beforeEach(() => {
    w = world();
  });

  it("reports a new fingerprint once, however often it recurs while still open", async () => {
    w.seen("fp1", T0);
    expect(await run(w, T0 + 1)).toEqual({ alerted: 1 });
    expect(w.sent).toHaveLength(1);
    expect(w.sent[0].subject).toBe("New errors (1)");
    expect(w.sent[0].text).toContain("[server] /api/me — boom fp1");

    for (let h = 1; h <= 30; h++) {
      w.seen("fp1", T0 + h * HOUR);
      expect(await run(w, T0 + h * HOUR + 1)).toEqual({ alerted: 0 });
    }
    expect(w.sent).toHaveLength(1);
  });

  it("covers groups written directly (not through the buffer): it reads the table, whatever wrote the row", async () => {
    w.seen("direct", T0, { source: "cron", route: "/api/cron/daily", message: "daily backup: store PUT 503" });
    expect(await run(w, T0 + 1)).toEqual({ alerted: 1 });
    expect(w.sent[0].text).toContain("[cron] /api/cron/daily — daily backup: store PUT 503");
  });

  it("several new groups go out as one email", async () => {
    w.seen("a", T0);
    w.seen("b", T0 + 1);
    w.seen("c", T0 + 2);
    expect(await run(w, T0 + 10)).toEqual({ alerted: 3 });
    expect(w.sent).toHaveLength(1);
    expect(w.sent[0].subject).toBe("New errors (3)");
  });

  it("warnings, resolved groups and groups last seen over a week ago are not reported", async () => {
    w.seen("warn", T0, { severity: "warn" });
    w.seen("resolved", T0, { resolvedAt: T0 + 1 });
    w.seen("old", T0 - LOOKBACK_MS - HOUR);
    expect(await run(w, T0 + 10)).toEqual({ alerted: 0 });
    expect(w.sent).toHaveLength(0);
  });

  it("resolved and seen again → reported again, labelled as back — but not within 6 hours of the last report", async () => {
    w.seen("fp1", T0);
    await run(w, T0 + 1);
    w.resolve("fp1", T0 + 10 * 60_000);
    // Resolved and quiet: nothing to say.
    expect(await run(w, T0 + HOUR)).toEqual({ alerted: 0 });
    // Comes straight back, 2 h after the first report: held.
    w.seen("fp1", T0 + 2 * HOUR);
    expect(await run(w, T0 + 2 * HOUR + 1)).toEqual({ alerted: 0 });
    expect(await run(w, T0 + 5 * HOUR)).toEqual({ alerted: 0 });
    expect(w.sent).toHaveLength(1);
    // Past the window: reported, once.
    expect(await run(w, T0 + REPEAT_AFTER_MS + 60_000)).toEqual({ alerted: 1 });
    expect(w.sent).toHaveLength(2);
    expect(w.sent[1].text).toContain("(1 back after being resolved)");
    expect(await run(w, T0 + REPEAT_AFTER_MS + HOUR)).toEqual({ alerted: 0 });
    expect(w.sent).toHaveLength(2);
  });

  it("resolved long after the report and seen again → reported at the next fold", async () => {
    w.seen("fp1", T0);
    await run(w, T0 + 1);
    w.resolve("fp1", T0 + 20 * HOUR);
    w.seen("fp1", T0 + 21 * HOUR);
    expect(await run(w, T0 + 21 * HOUR + 1)).toEqual({ alerted: 1 });
  });

  it("two folds at once: the claim decides, the owner gets one email", async () => {
    w.seen("fp1", T0);
    w.seen("fp2", T0);
    const [a, b] = await Promise.all([run(w, T0 + 1), run(w, T0 + 1)]);
    expect(a.alerted + b.alerted).toBe(2);
    expect(w.sent).toHaveLength(1);
  });

  it("a fingerprint another instance claimed in between is left out of this email", async () => {
    w.seen("fp1", T0);
    w.seen("fp2", T0);
    const claim = w.deps.claim;
    w.deps.claim = async (fps, now) => {
      w.state.set("fp1", { rearmed: false, retry: false, updatedAt: now }); // the other instance got there first
      return claim(fps, now);
    };
    expect(await run(w, T0 + 1)).toEqual({ alerted: 1 });
    expect(w.sent[0].subject).toBe("New errors (1)");
    expect(w.sent[0].text).toContain("boom fp2");
    expect(w.sent[0].text).not.toContain("boom fp1");
  });

  it("a failed send gives the claim back: the same groups go out with the next fold, still labelled new", async () => {
    w.seen("fp1", T0);
    w.sendOk = false;
    expect(await run(w, T0 + 1)).toEqual({ alerted: 0, skipped: "send failed" });
    expect(w.sent).toHaveLength(0);
    w.sendOk = true;
    expect(await run(w, T0 + HOUR)).toEqual({ alerted: 1 });
    expect(w.sent[0].text).toContain("(1 new)");
    expect(await run(w, T0 + 2 * HOUR)).toEqual({ alerted: 0 });
  });

  it("a send that throws or never answers is a failed send, not an exception or a hang", async () => {
    w.seen("fp1", T0);
    w.sendOk = "throw";
    await expect(run(w, T0 + 1)).resolves.toEqual({ alerted: 0, skipped: "send failed" });
    w.sendOk = "hang";
    const started = Date.now();
    // A 3 s budget: the send is given up at the deadline.
    await expect(run(w, T0 + HOUR, 3_000)).resolves.toEqual({ alerted: 0, skipped: "send failed" });
    expect(Date.now() - started).toBeLessThan(6_000);
    w.sendOk = true;
    expect(await run(w, T0 + 2 * HOUR)).toEqual({ alerted: 1 });
  });

  it("never throws: a database error is swallowed and reported as failed", async () => {
    w.deps.candidates = async () => {
      throw new Error("terminating connection");
    };
    await expect(run(w, T0)).resolves.toEqual({ alerted: 0, skipped: "failed" });
    w.deps.candidates = async () => [];
    w.deps.prune = async () => {
      throw new Error("deadlock");
    };
    await expect(run(w, T0)).resolves.toEqual({ alerted: 0, skipped: "failed" });
  });

  it("does nothing without a mail configuration, and claims nothing — the groups are reported once mail works", async () => {
    w.seen("fp1", T0);
    w.configured = false;
    expect(await run(w, T0 + 1)).toEqual({ alerted: 0, skipped: "mail not configured" });
    expect(w.state.size).toBe(0);
    w.configured = true;
    expect(await run(w, T0 + HOUR)).toEqual({ alerted: 1 });
  });

  it("does nothing when the caller's deadline is too close", async () => {
    w.seen("fp1", T0);
    expect(await alertNewErrors({ deadline: Date.now() + 1_000, now: T0 + 1 }, w.deps)).toEqual({ alerted: 0, skipped: "no time" });
    expect(w.state.size).toBe(0);
  });

  it(`lists at most ${MAX_PER_EMAIL} groups per email and sends the rest with the next fold`, async () => {
    for (let i = 0; i < MAX_PER_EMAIL + 7; i++) w.seen(`fp${i}`, T0 + i);
    expect(await run(w, T0 + HOUR)).toEqual({ alerted: MAX_PER_EMAIL });
    expect(w.sent[0].subject).toBe(`New errors (${MAX_PER_EMAIL})`);
    expect(w.sent[0].text).toContain("More are waiting");
    expect(await run(w, T0 + 2 * HOUR)).toEqual({ alerted: 7 });
    expect(w.sent[1].text).not.toContain("More are waiting");
    expect(await run(w, T0 + 3 * HOUR)).toEqual({ alerted: 0 });
  });

  it("forgets fingerprints whose group was deleted by retention: the error coming back later is new again", async () => {
    w.seen("fp1", T0);
    await run(w, T0 + 1);
    w.groups.delete("fp1");
    await run(w, T0 + HOUR);
    expect(w.state.size).toBe(0);
    w.seen("fp1", T0 + 100 * 24 * HOUR);
    expect(await run(w, T0 + 100 * 24 * HOUR + 1)).toEqual({ alerted: 1 });
  });
});

describe("the SQL behind it (default dependencies against a recording database)", () => {
  it("the state key is err_alert:<fingerprint>", () => {
    expect(ALERT_STATE_PREFIX).toBe("err_alert:");
    expect(alertStateKey("abc")).toBe("err_alert:abc");
    expect(REPEAT_AFTER_MS).toBe(6 * HOUR);
  });

  it("selects unresolved error-severity groups that are unreported or re-armed past the window; claims with one upsert", async () => {
    vi.resetModules();
    const dialect = new PgDialect();
    const executed: string[] = [];
    const calls: { method: string; args: unknown[] }[] = [];
    const chain = (result: unknown): unknown =>
      new Proxy(function () {}, {
        get(_t, prop) {
          if (prop === "then") return (ok: (v: unknown) => unknown) => Promise.resolve(result).then(ok);
          return (...args: unknown[]) => {
            calls.push({ method: String(prop), args });
            return chain(result);
          };
        },
      });
    const row = { fingerprint: "f".repeat(40), source: "server", route: "/api/me", message: "boom", count: 2, first_seen_at: new Date(T0), last_seen_at: new Date(T0), reopened: false };
    vi.doMock("@/lib/db", async () => ({
      hasDatabase: () => true,
      schema: await vi.importActual("@/lib/db/schema"),
      db: () => ({
        execute: async (q: Parameters<PgDialect["sqlToQuery"]>[0]) => {
          executed.push(dialect.sqlToQuery(q).sql.replace(/\s+/g, " ").trim());
          return { rows: [row] };
        },
        insert: () => chain([{ key: `err_alert:${row.fingerprint}` }]),
        update: () => chain([]),
      }),
    }));
    const send = vi.fn(async () => true);
    vi.doMock("@/lib/admin/notify", () => ({ notifyOwnerSent: send }));
    vi.stubEnv("OWNER_EMAIL", "owner@example.com");
    vi.stubEnv("RESEND_API_KEY", "re_test_placeholder");
    try {
      const mod = await import("@/lib/admin/errorAlerts");
      expect(await mod.alertNewErrors({ deadline: Date.now() + 30_000 })).toEqual({ alerted: 1 });
      const q = executed[0];
      expect(q).toContain("from error_groups g left join app_state s on s.key = $1 || g.fingerprint");
      expect(q).toContain("g.resolved_at is null");
      expect(q).toContain("g.severity <> 'warn'");
      expect(q).toContain("s.key is null or ((s.value ->> 'rearmed') = 'true' and s.updated_at < $");
      const upsert = calls.find((c) => c.method === "onConflictDoUpdate")!;
      expect(Object.keys(upsert.args[0] as object).sort()).toEqual(["set", "setWhere", "target"]);
      expect(send).toHaveBeenCalledTimes(1);
      expect((send.mock.calls[0] as unknown as [string, string, string])[0]).toBe("New errors (1)");
      expect((send.mock.calls[0] as unknown as [string, string, string])[2]).toBe("errors");

      // Resolving re-arms the row and never throws, even when the database does.
      await mod.rearmErrorAlert(row.fingerprint);
      expect(calls.some((c) => c.method === "set")).toBe(true);
    } finally {
      vi.unstubAllEnvs();
      vi.doUnmock("@/lib/db");
      vi.doUnmock("@/lib/admin/notify");
      vi.resetModules();
    }
  });
});
