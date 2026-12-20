import { describe, expect, it } from "vitest";
import { isChunkLoadError, shouldReload } from "@/lib/staleBuild";

describe("a script file of a previous deployment that is gone", () => {
  it("recognises the loaders' errors", () => {
    expect(isChunkLoadError(Object.assign(new Error("Failed to load chunk /_next/static/chunks/3hrlaunlt9fny.js from module 64893"), { name: "ChunkLoadError" }))).toBe(true);
    expect(isChunkLoadError(new Error("Failed to load chunk /_next/static/chunks/abc.js"))).toBe(true);
    expect(isChunkLoadError(new Error("Loading chunk 42 failed."))).toBe(true);
    expect(isChunkLoadError(new Error("Loading CSS chunk 7 failed."))).toBe(true);
    expect(isChunkLoadError(new Error("Cannot read properties of undefined"))).toBe(false);
    expect(isChunkLoadError(null)).toBe(false);
  });

  it("reloads once, then lets the error show", () => {
    const chunk = Object.assign(new Error("Failed to load chunk x"), { name: "ChunkLoadError" });
    const now = 1_800_000_000_000;
    expect(shouldReload(chunk, null, now)).toBe(true);
    // Just reloaded for one and it failed again: a fault of the current build, to be shown and reported.
    expect(shouldReload(chunk, now - 10_000, now)).toBe(false);
    // Much later in the same tab (another deployment): reload again.
    expect(shouldReload(chunk, now - 6 * 60_000, now)).toBe(true);
    expect(shouldReload(new Error("boom"), null, now)).toBe(false);
  });
});
