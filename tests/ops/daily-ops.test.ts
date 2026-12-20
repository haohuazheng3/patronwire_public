import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", async () => ({
  db: () => {
    throw new Error("not used");
  },
  hasDatabase: () => true,
  schema: await vi.importActual("@/lib/db/schema"),
}));

import { runDailyOps, type DailyOpsJobs } from "@/lib/ops/daily";

const BACKUP = { tables: 12, rows: 340, bytes: 20_480, key: "backups/critical-2026-12-20.json.gz" };

function jobs(over: Partial<DailyOpsJobs> = {}) {
  const recorded: string[] = [];
  const logged: string[] = [];
  const order: string[] = [];
  const deadlines: Record<string, number> = {};
  const j: DailyOpsJobs = {
    backup: async (o) => {
      order.push("backup");
      deadlines.backup = o.deadline;
      return BACKUP;
    },
    gsc: async (o) => {
      order.push("gsc");
      deadlines.gsc = o.deadline;
      return { days: 3, rows: 1200 };
    },
    hasDatabase: () => true,
    record: async (m) => {
      recorded.push(m);
    },
    log: async (m) => {
      logged.push(m);
    },
    ...over,
  };
  return { j, recorded, logged, order, deadlines };
}

describe("runDailyOps", () => {
  it("runs the backup, then the Search Console pull, inside the deadline it was given", async () => {
    const { j, recorded, logged, order, deadlines } = jobs();
    const deadline = Date.now() + 90_000;
    expect(await runDailyOps({ deadline }, j)).toEqual({ ok: true, backup: BACKUP, gsc: { days: 3, rows: 1200 }, errors: [] });
    expect(logged).toEqual(["daily ops: backup backups/critical-2026-12-20.json.gz (340 rows, 20480 bytes); search console 3 days, 1200 rows"]);
    expect(order).toEqual(["backup", "gsc"]);
    // The backup leaves the last 45 s to the pull.
    expect(deadlines.backup).toBe(deadline - 45_000);
    expect(deadlines.gsc).toBe(deadline);
    expect(recorded).toEqual([]);
  });

  it("a failed backup is recorded and makes the run not ok — and the pull still runs", async () => {
    const { j, recorded, order } = jobs({
      backup: async () => {
        throw new Error("store PUT backups/critical-2026-12-20.json.gz: 503");
      },
    });
    const r = await runDailyOps({ deadline: Date.now() + 90_000 }, j);
    expect(r.ok).toBe(false);
    expect(r.backup).toBeNull();
    expect(r.gsc).toEqual({ days: 3, rows: 1200 });
    expect(order).toEqual(["gsc"]);
    expect(recorded).toEqual(["daily backup: store PUT backups/critical-2026-12-20.json.gz: 503"]);
    expect(r.errors).toEqual(recorded);
  });

  it("a backup skipped for lack of time is a failure too (a day without a backup must not pass unnoticed)", async () => {
    const { j, recorded } = jobs({ backup: async () => null });
    const r = await runDailyOps({ deadline: Date.now() + 90_000 }, j);
    expect(r.ok).toBe(false);
    expect(recorded).toEqual(["daily backup: skipped — not enough time left in the daily cycle"]);
  });

  it("no database at all (local run): nothing to back up, nothing to report", async () => {
    const { j, recorded } = jobs({ backup: async () => null, hasDatabase: () => false, gsc: async () => ({ skipped: "no database" }) });
    expect(await runDailyOps({ deadline: Date.now() + 90_000 }, j)).toEqual({ ok: true, backup: null, gsc: { skipped: "no database" }, errors: [] });
    expect(recorded).toEqual([]);
  });

  it("a skipped pull (not configured, no access) is not an error; a failing one is recorded and the backup result stands", async () => {
    const skipped = jobs({ gsc: async () => ({ skipped: "not configured" }) });
    expect(await runDailyOps({ deadline: Date.now() + 90_000 }, skipped.j)).toMatchObject({ ok: true, gsc: { skipped: "not configured" } });
    expect(skipped.recorded).toEqual([]);

    const failing = jobs({
      gsc: async () => {
        throw new Error("oauth2.googleapis.com answered 400: invalid_grant");
      },
    });
    const r = await runDailyOps({ deadline: Date.now() + 90_000 }, failing.j);
    expect(r).toMatchObject({ ok: false, backup: BACKUP, gsc: null });
    expect(failing.recorded).toEqual(["search console pull: oauth2.googleapis.com answered 400: invalid_grant"]);
  });
});

describe("runDailyOps never throws", () => {
  it("even when recording the failure or writing the log line fails", async () => {
    const { j } = jobs({
      backup: async () => {
        throw new Error("boom");
      },
      record: async () => {
        throw new Error("database down");
      },
      log: async () => {
        throw new Error("database down");
      },
    });
    await expect(runDailyOps({ deadline: Date.now() + 90_000 }, j)).resolves.toMatchObject({ ok: false, errors: ["daily backup: boom"] });
  });

  it("the log line says what did not happen", async () => {
    const { j, logged } = jobs({
      backup: async () => {
        throw new Error("boom");
      },
      gsc: async () => ({ skipped: "no access" }),
    });
    await runDailyOps({ deadline: Date.now() + 90_000 }, j);
    expect(logged).toEqual(["daily ops: backup not written; search console skipped (no access)"]);
  });
});
