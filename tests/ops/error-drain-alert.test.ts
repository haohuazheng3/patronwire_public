import { beforeEach, describe, expect, it, vi } from "vitest";

/** Every fold of the buffered errors ends with the owner alert — also when there was nothing to fold or the fold failed. */

const h = vi.hoisted(() => ({
  listKeys: vi.fn(),
  getJson: vi.fn(),
  deleteKey: vi.fn(),
  alert: vi.fn<(o: { deadline: number }) => Promise<{ alerted: number }>>(async () => ({ alerted: 0 })),
  hasDb: true,
}));

vi.mock("@/lib/db", async () => ({ db: () => ({}), hasDatabase: () => h.hasDb, schema: await vi.importActual("@/lib/db/schema") }));
vi.mock("@/lib/readmodel/store", () => ({ putJson: vi.fn(), listKeys: h.listKeys, getJson: h.getJson, deleteKey: h.deleteKey }));
vi.mock("@/lib/admin/errorAlerts", () => ({ alertNewErrors: h.alert }));

import { drainBufferedErrors } from "@/lib/admin/errorDrain";

beforeEach(() => {
  h.hasDb = true;
  h.listKeys.mockReset();
  h.getJson.mockReset();
  h.deleteKey.mockReset();
  h.alert.mockClear();
  (globalThis as { __pwErrorDrain?: unknown }).__pwErrorDrain = null;
});

describe("drainBufferedErrors → alertNewErrors", () => {
  it("runs the alert with the fold's deadline when nothing was buffered (directly recorded errors still need reporting)", async () => {
    h.listKeys.mockResolvedValue([]);
    const deadline = Date.now() + 8_000;
    expect(await drainBufferedErrors({ deadline })).toEqual({ files: 0, groups: 0, newGroups: 0, overflowed: 0 });
    expect(h.alert).toHaveBeenCalledTimes(1);
    expect(h.alert.mock.calls[0][0]).toEqual({ deadline });
  });

  it("runs the alert even when the fold itself fails, and the fold's error still reaches the caller", async () => {
    h.listKeys.mockRejectedValue(new Error("store LIST 503"));
    await expect(drainBufferedErrors({ deadline: Date.now() + 8_000 })).rejects.toThrow("store LIST 503");
    expect(h.alert).toHaveBeenCalledTimes(1);
  });

  it("a second fold arriving while one is running does not alert a second time", async () => {
    let release: (v: string[]) => void = () => {};
    h.listKeys.mockReturnValue(new Promise<string[]>((r) => (release = r)));
    const first = drainBufferedErrors({ deadline: Date.now() + 8_000 });
    const second = await drainBufferedErrors({ deadline: Date.now() + 8_000 });
    expect(second.files).toBe(0);
    expect(h.alert).not.toHaveBeenCalled();
    release([]);
    await first;
    expect(h.alert).toHaveBeenCalledTimes(1);
  });
});
