import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** recordError when the database is the thing that is down: the report must not exist only in the function log. */

const h = vi.hoisted(() => ({ db: vi.fn(), hasDb: true, bufferError: vi.fn<(e: Record<string, unknown>) => Promise<void>>(async () => {}) }));

vi.mock("@/lib/db", async () => ({ db: h.db, hasDatabase: () => h.hasDb, schema: await vi.importActual("@/lib/db/schema") }));
vi.mock("@/lib/admin/errorBuffer", () => ({ bufferError: h.bufferError }));

import { recordError } from "@/lib/errors";

function insertThat(result: () => Promise<unknown>) {
  const chain = { values: () => chain, onConflictDoUpdate: () => result() };
  return { insert: () => chain };
}

describe("recordError", () => {
  beforeEach(() => {
    h.hasDb = true;
    h.db.mockReset();
    h.bufferError.mockClear();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it("writes the group directly when the database answers; nothing is buffered", async () => {
    h.db.mockImplementation(() => insertThat(async () => []));
    await recordError("cron", "ingest hourly: boom", { stage: "podcasts" }, { route: "/api/cron/hourly" });
    expect(h.db).toHaveBeenCalledTimes(1);
    expect(h.bufferError).not.toHaveBeenCalled();
  });

  it("falls back to the buffered inbox, with the same fields, when the write fails", async () => {
    h.db.mockImplementation(() =>
      insertThat(async () => {
        throw new Error("connect ETIMEDOUT");
      }),
    );
    await expect(recordError("cron", "publish: connect ETIMEDOUT", { stage: "publish" }, { route: "/api/cron/hourly", severity: "warn" })).resolves.toBeUndefined();
    expect(h.bufferError).toHaveBeenCalledTimes(1);
    expect(h.bufferError.mock.calls[0][0]).toEqual({ source: "cron", message: "publish: connect ETIMEDOUT", sample: { stage: "publish" }, route: "/api/cron/hourly", severity: "warn" });
  });

  it("also when the database client cannot even be created", async () => {
    h.db.mockImplementation(() => {
      throw new Error("too many connections");
    });
    await recordError("server", "billing: sync failed");
    expect(h.bufferError.mock.calls[0][0]).toMatchObject({ source: "server", message: "billing: sync failed", sample: null, route: null });
  });

  it("never throws, even if buffering fails too", async () => {
    h.db.mockImplementation(() => {
      throw new Error("down");
    });
    h.bufferError.mockRejectedValueOnce(new Error("store down"));
    await expect(recordError("server", "x")).resolves.toBeUndefined();
  });

  it("without a database configured (local runs) it only logs", async () => {
    h.hasDb = false;
    await recordError("server", "local only");
    expect(h.db).not.toHaveBeenCalled();
    expect(h.bufferError).not.toHaveBeenCalled();
  });
});
