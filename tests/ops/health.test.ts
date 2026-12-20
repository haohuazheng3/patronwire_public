import { describe, expect, it } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import {
  CYCLE_LIMITS_MIN,
  ERROR_SUMMARY_MAX,
  RECOMMENDED_ENV,
  REQUIRED_ENV,
  STRIPE_KEY_ENV,
  cycleStates,
  cyclesCheck,
  errorsCheck,
  isSet,
  missingEnv,
  missingRecommended,
  stripeCheck,
  stripeMode,
} from "@/lib/admin/health";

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

  it(".env.example documents every required and recommended name (one name of an either-or requirement is enough)", () => {
    const example = readFileSync(join(process.cwd(), ".env.example"), "utf8");
    for (const n of [...REQUIRED_ENV, ...Object.keys(RECOMMENDED_ENV)]) {
      expect(n.split("|").some((alt) => new RegExp(`^${alt}=`, "m").test(example)), n).toBe(true);
    }
  });
});

describe("the Stripe key may live under either name", () => {
  it("the requirement is met by STRIPE_ORG_API or STRIPE_SECRET_KEY, and reported once when both are missing", () => {
    expect(STRIPE_KEY_ENV).toEqual(["STRIPE_ORG_API", "STRIPE_SECRET_KEY"]);
    const req = REQUIRED_ENV.filter((n) => n.includes("STRIPE") && n !== "STRIPE_WEBHOOK_SECRET");
    expect(req).toEqual(["STRIPE_ORG_API|STRIPE_SECRET_KEY"]);
    expect(missingEnv(req, (n) => ({ STRIPE_ORG_API: "sk_org_live_x" })[n])).toEqual([]);
    expect(missingEnv(req, (n) => ({ STRIPE_SECRET_KEY: "sk_live_x" })[n])).toEqual([]);
    expect(missingEnv(req, () => undefined)).toEqual(["STRIPE_ORG_API or STRIPE_SECRET_KEY"]);
    expect(missingEnv(req, (n) => ({ STRIPE_ORG_API: "[SENSITIVE]" })[n])).toEqual(["STRIPE_ORG_API or STRIPE_SECRET_KEY"]);
  });
});

describe("Stripe mode from the key prefix (no API call, no key in the output)", () => {
  const envOf = (o: Record<string, string>) => (n: string) => o[n];
  const WH = { STRIPE_WEBHOOK_SECRET: "whsec_x" };

  it("live and test keys of every kind: account, restricted, organisation", () => {
    for (const key of ["sk_live_abc", "rk_live_abc", "sk_org_live_abc"]) expect(stripeMode(envOf({ ...WH, STRIPE_SECRET_KEY: key })), key).toBe("live");
    for (const key of ["sk_test_abc", "rk_test_abc", "sk_org_test_abc"]) expect(stripeMode(envOf({ ...WH, STRIPE_ORG_API: key })), key).toBe("test");
  });

  it("the organisation key's name wins over the older one", () => {
    expect(stripeMode(envOf({ ...WH, STRIPE_ORG_API: "sk_org_live_a", STRIPE_SECRET_KEY: "sk_test_b" }))).toBe("live");
    expect(stripeMode(envOf({ ...WH, STRIPE_ORG_API: "", STRIPE_SECRET_KEY: "sk_test_b" }))).toBe("test");
  });

  it("not configured: no key, a placeholder, a publishable key, an unknown shape, or no webhook secret", () => {
    expect(stripeMode(envOf(WH))).toBe("not configured");
    expect(stripeMode(envOf({ ...WH, STRIPE_SECRET_KEY: "[SENSITIVE]" }))).toBe("not configured");
    expect(stripeMode(envOf({ ...WH, STRIPE_SECRET_KEY: "pk_live_abc" }))).toBe("not configured");
    expect(stripeMode(envOf({ ...WH, STRIPE_SECRET_KEY: "whatever" }))).toBe("not configured");
    expect(stripeMode(envOf({ STRIPE_SECRET_KEY: "sk_live_abc" }))).toBe("not configured");
  });

  it("production fails unless live; elsewhere the mode is only reported", () => {
    const test = envOf({ ...WH, STRIPE_SECRET_KEY: "sk_test_abc" });
    const live = envOf({ ...WH, STRIPE_SECRET_KEY: "sk_live_abc" });
    expect(stripeCheck(true, live)).toEqual({ ok: true, detail: "live" });
    expect(stripeCheck(true, test)).toEqual({ ok: false, detail: "test" });
    expect(stripeCheck(true, envOf({}))).toEqual({ ok: false, detail: "not configured" });
    expect(stripeCheck(false, test)).toEqual({ ok: true, detail: "test" });
    expect(stripeCheck(false, envOf({}))).toEqual({ ok: true, detail: "not configured" });
    // The detail is one of three words: the key never appears.
    expect(JSON.stringify(stripeCheck(true, live))).not.toContain("abc");
  });
});

describe("open errors fail the deep check", () => {
  it("none → ok; unknown → a warning, not a failure (the database check covers that)", () => {
    expect(errorsCheck({ count: 0, latest: null })).toEqual({ ok: true, detail: "0 open error groups" });
    expect(errorsCheck(null)).toEqual({ ok: true, warn: true, detail: "unknown" });
  });

  it("any open group → not ok, with the count and the latest one's summary", () => {
    const one = errorsCheck({ count: 1, latest: { source: "cron", route: "/api/cron/hourly", message: "ingest hourly: connect ETIMEDOUT" } });
    expect(one).toEqual({ ok: false, detail: "1 open error group; latest: [cron] /api/cron/hourly: ingest hourly: connect ETIMEDOUT" });
    const many = errorsCheck({ count: 7, latest: { source: "client", route: null, message: "x" } });
    expect(many.ok).toBe(false);
    expect(many.detail).toBe("7 open error groups; latest: [client]: x");
  });

  it("cuts the latest summary to 120 characters and flattens line breaks", () => {
    const c = errorsCheck({ count: 2, latest: { source: "server", route: "/api/x", message: `line one\n  line two ${"y".repeat(400)}` } });
    const summary = c.detail!.split("; latest: ")[1];
    expect(summary.length).toBe(ERROR_SUMMARY_MAX);
    expect(ERROR_SUMMARY_MAX).toBe(120);
    expect(summary).not.toMatch(/\n/);
    expect(summary.endsWith("…")).toBe(true);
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
