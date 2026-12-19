import { describe, expect, it } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { CYCLE_LIMITS_MIN, RECOMMENDED_ENV, REQUIRED_ENV, cycleStates, cyclesCheck, isSet, missingEnv, missingRecommended } from "@/lib/admin/health";

const NOW = Date.parse("2026-12-19T12:00:00Z");
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();

describe("required env (names only)", () => {
  it("lists the names that are missing, empty or placeholders", () => {
    const env: Record<string, string> = { DATABASE_URL: "x", CRON_SECRET: "  ", STORE_URL: "[SENSITIVE]", STORE_TOKEN: "t" };
    const missing = missingEnv(["DATABASE_URL", "CRON_SECRET", "STORE_URL", "STORE_TOKEN", "RESEND_API_KEY"], (n) => env[n]);
    expect(missing).toEqual(["CRON_SECRET", "STORE_URL", "RESEND_API_KEY"]);
  });

  it("isSet treats `vercel pull` placeholders as unset", () => {
    expect(isSet("[SENSITIVE]")).toBe(false);
    expect(isSet("")).toBe(false);
    expect(isSet(undefined)).toBe(false);
    expect(isSet("value")).toBe(true);
  });

  it("covers the contract's required names", () => {
    for (const n of ["DATABASE_URL", "CLERK_SECRET_KEY", "STORE_URL", "STORE_TOKEN", "CRON_SECRET", "ADMIN_SESSION_SECRET", "NEXT_PUBLIC_FLOWGLANCE_KEY"]) {
      expect(REQUIRED_ENV).toContain(n);
    }
    expect(new Set(REQUIRED_ENV).size).toBe(REQUIRED_ENV.length);
  });
});

describe("recommended env (warned, never failing)", () => {
  it("warns when UNSUBSCRIBE_SECRET is missing, with what it costs", () => {
    expect(missingRecommended(() => undefined)).toEqual([{ name: "UNSUBSCRIBE_SECRET", effect: RECOMMENDED_ENV.UNSUBSCRIBE_SECRET }]);
    expect(missingRecommended(() => "set")).toEqual([]);
    expect(REQUIRED_ENV).not.toContain("UNSUBSCRIBE_SECRET");
  });

  it(".env.example documents every required and recommended name", () => {
    const example = readFileSync(join(process.cwd(), ".env.example"), "utf8");
    for (const n of [...REQUIRED_ENV, ...Object.keys(RECOMMENDED_ENV)]) expect(example, n).toMatch(new RegExp(`^${n}=`, "m"));
  });
});

describe("IndexNow key shape is the same everywhere", () => {
  const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
  // The spec's 8-128 of [A-Za-z0-9-] everywhere: a key deploy.yml accepts is also served by the rewrite (the Vercel
  // fallback build has no public/<key>.txt), and an existing non-hex key keeps working on every path.
  it("8-128 of [A-Za-z0-9-] in next.config.ts, deploy.yml, scripts/indexnow.mjs and .env.example", () => {
    expect(read("next.config.ts")).toContain("/:key([A-Za-z0-9-]{8,128}).txt");
    // .github stays private; a clone of the public mirror has no workflows.
    if (existsSync(join(process.cwd(), ".github/workflows/deploy.yml"))) expect(read(".github/workflows/deploy.yml")).toContain("grep -Eq '^[A-Za-z0-9-]{8,128}$'");
    expect(read("scripts/indexnow.mjs")).toContain("/^[A-Za-z0-9-]{8,128}$/");
    expect(read(".env.example")).toMatch(/8-128 characters of a-z, A-Z, 0-9, -/);
  });

  it("the rewrite pattern takes the keys the spec allows and nothing with a path or dot", () => {
    const src = read("next.config.ts").match(/source: "\/:key\(([^)]+)\)\.txt"/)?.[1];
    expect(src).toBeDefined();
    const re = new RegExp(`^${src}$`);
    for (const ok of ["0123456789abcdef0123456789abcdef", "My-Key-2026", "a".repeat(128)]) expect(re.test(ok), ok).toBe(true);
    for (const bad of ["short", "a".repeat(129), "../etc", "a.b.c.d.e.f", "key_with_underscore"]) expect(re.test(bad), bad).toBe(false);
  });
});

describe("cycle freshness from the heartbeat", () => {
  it("no heartbeat: hourly is bad (cron not running), daily/weekly are idle", () => {
    const s = cycleStates(null, NOW);
    expect(s.map((c) => [c.cycle, c.state])).toEqual([
      ["hourly", "bad"],
      ["daily", "idle"],
      ["weekly", "idle"],
    ]);
    expect(cyclesCheck(s).ok).toBe(false);
  });

  it("fresh and ok → ok; finished with errors → warn (not counted against ok)", () => {
    const s = cycleStates({ hourly: { at: ago(30), ok: false, ms: 120_000 }, daily: { at: ago(600), ok: true, ms: 1000 } }, NOW);
    expect(s[0]).toMatchObject({ cycle: "hourly", state: "warn", ageMin: 30, lastOk: false });
    expect(s[1]).toMatchObject({ cycle: "daily", state: "ok" });
    const check = cyclesCheck(s);
    expect(check.ok).toBe(true);
    expect(check.warn).toBe(true);
  });

  it("older than its limit → bad", () => {
    const s = cycleStates(
      {
        hourly: { at: ago(CYCLE_LIMITS_MIN.hourly + 1), ok: true, ms: 1 },
        daily: { at: ago(CYCLE_LIMITS_MIN.daily - 1), ok: true, ms: 1 },
        weekly: { at: ago(CYCLE_LIMITS_MIN.weekly + 60), ok: true, ms: 1 },
      },
      NOW,
    );
    expect(s.map((c) => c.state)).toEqual(["bad", "ok", "bad"]);
    expect(cyclesCheck(s).ok).toBe(false);
  });

  it("an unreadable timestamp counts as late", () => {
    const s = cycleStates({ hourly: { at: "not a date", ok: true, ms: 1 } }, NOW);
    expect(s[0].state).toBe("bad");
    expect(s[0].ageMin).toBeNull();
  });
});
