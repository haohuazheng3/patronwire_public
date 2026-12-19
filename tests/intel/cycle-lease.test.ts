/** Publish lease (ing-7, store-2): overlapping cycles never publish at the same time. In-memory store, fake clock. */
import { describe, expect, it } from "vitest";
import { acquirePublishLease, releasePublishLease, type LeaseStore, type PublishLease } from "@/lib/cycle";

function memStore(start = 1_000_000): LeaseStore & { lease: PublishLease | null; clock: number } {
  const s = {
    lease: null as PublishLease | null,
    clock: start,
    get: async () => s.lease,
    put: async (l: PublishLease | null) => {
      s.lease = l;
    },
    sleep: async (ms: number) => {
      s.clock += ms;
    },
    now: () => s.clock,
  };
  return s;
}

describe("publish lease", () => {
  it("one holder at a time; the other gives up at its wait limit", async () => {
    const st = memStore();
    const a = await acquirePublishLease("daily", { ttlMs: 600_000, waitUntil: st.clock + 60_000 }, st);
    expect(a).toMatch(/^daily:/);
    const b = await acquirePublishLease("hourly", { ttlMs: 600_000, waitUntil: st.clock + 60_000 }, st);
    expect(b).toBeNull();
    await releasePublishLease(a as string, st);
    const c = await acquirePublishLease("hourly", { ttlMs: 600_000, waitUntil: st.clock + 60_000 }, st);
    expect(c).toMatch(/^hourly:/);
  });

  it("an expired lease (crashed holder) is taken over", async () => {
    const st = memStore();
    st.lease = { owner: "daily:dead", cycle: "daily", until: new Date(st.clock - 1).toISOString() };
    expect(await acquirePublishLease("hourly", { ttlMs: 60_000, waitUntil: st.clock }, st)).toMatch(/^hourly:/);
  });

  it("losing a write race (another writer overwrote the claim) is not ownership", async () => {
    const st = memStore();
    const realPut = st.put;
    let first = true;
    st.put = async (l) => {
      await realPut(l);
      if (first && l) {
        first = false;
        st.lease = { owner: "daily:other", cycle: "daily", until: new Date(st.clock + 600_000).toISOString() };
      }
    };
    expect(await acquirePublishLease("hourly", { ttlMs: 60_000, waitUntil: st.clock + 10_000 }, st)).toBeNull();
  });

  it("release only clears a lease we still own", async () => {
    const st = memStore();
    st.lease = { owner: "daily:other", cycle: "daily", until: new Date(st.clock + 600_000).toISOString() };
    await releasePublishLease("hourly:me", st);
    expect(st.lease?.owner).toBe("daily:other");
  });
});
