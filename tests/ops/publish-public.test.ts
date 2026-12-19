import { describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  HARD_EXCLUDE,
  globToRe,
  isBinaryPath,
  isHardExcluded,
  markdownViolations,
  mirrorPath,
  parseAllowlist,
  secretFinding,
  selectFiles,
} from "../../scripts/publish-public.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SCRIPT = join(ROOT, "scripts", "publish-public.mjs");
/** The allowlist itself stays private: in a clone of the public mirror the checks that read it are skipped. */
const PRIVATE_REPO = existsSync(join(ROOT, ".public-allowlist"));

/** Secret-shaped test values are assembled at run time so this file never trips the scan itself. */
const fake = (prefix: string, n: number, alphabet = "aB3dE6gH9k") => prefix + Array.from({ length: n }, (_, i) => alphabet[i % alphabet.length]).join("");

describe("globToRe", () => {
  it("`**` crosses directories, `*` stays in one segment", () => {
    const src = globToRe("src/**");
    expect(src.test("src/a.ts")).toBe(true);
    expect(src.test("src/app/brands/[slug]/page.tsx")).toBe(true);
    expect(src.test("srcx/a.ts")).toBe(false);
    expect(src.test("tests/src/a.ts")).toBe(false);

    const one = globToRe("scripts/*.mjs");
    expect(one.test("scripts/migrate.mjs")).toBe(true);
    expect(one.test("scripts/ops/x.mjs")).toBe(false);

    const deep = globToRe("**/fixtures/*.html");
    expect(deep.test("fixtures/a.html")).toBe(true);
    expect(deep.test("tests/intel/fixtures/a.html")).toBe(true);
    expect(deep.test("tests/intel/fixtures/sub/a.html")).toBe(false);
  });

  it("worker globs pick source and package files, never wrangler.toml", () => {
    const res = ["infra/workers/*/src/**", "infra/workers/*/package.json", "infra/workers/*/tsconfig.json"].map(globToRe);
    const hit = (f: string) => res.some((r) => r.test(f));
    expect(hit("infra/workers/store/src/index.ts")).toBe(true);
    expect(hit("infra/workers/mail/package.json")).toBe(true);
    expect(hit("infra/workers/mail/wrangler.toml")).toBe(false);
    expect(hit("infra/workers/mail/node_modules/x/index.js")).toBe(false);
  });

  it("escapes regex metacharacters and supports ?", () => {
    expect(globToRe("vitest.config.mts").test("vitestXconfigXmts")).toBe(false);
    expect(globToRe("a?.txt").test("ab.txt")).toBe(true);
    expect(globToRe("a?.txt").test("a/.txt")).toBe(false);
  });
});

describe("gate 1: hard excludes beat the allowlist", () => {
  const everything = ["**"];
  const files = [
    "README.md",
    ".env.example",
    ".env",
    ".env.local",
    ".env.production.local",
    ".github/workflows/deploy.yml",
    "docs/contracts.md",
    "ops-reports/2026-12-01.md",
    "data/seeds/brands.json",
    "src/content/blog/first-post.mdx",
    "infra/workers/mail/wrangler.toml",
    "infra/workers/store/wrangler.toml",
    "scripts/ops/venv-set.sh",
    "scripts/ops/publish-public-local.sh",
    "account.md",
    "seo.md",
    "gsc.md",
    "CLAUDE.md",
    "AGENTS.md",
    "src/lib/CLAUDE.md",
    "key.pem",
    ".data/store/rm/v1/home.json",
    ".claude/settings.local.json",
    "src/app/page.tsx",
    "tsconfig.tsbuildinfo",
  ];

  it("keeps only what is allowed", () => {
    expect(selectFiles(files, everything)).toEqual([".env.example", "README.md", "src/app/page.tsx"]);
  });

  it("every hard-exclude pattern is anchored to a path, not a substring of a filename", () => {
    expect(isHardExcluded("src/lib/docs/helper.ts")).toBe(false);
    expect(isHardExcluded("src/app/environment/page.tsx")).toBe(false);
    expect(isHardExcluded("src/lib/seo/siteLd.ts")).toBe(false);
    expect(HARD_EXCLUDE.length).toBeGreaterThan(10);
  });

  it.skipIf(!PRIVATE_REPO)("the real allowlist publishes the app and keeps private files out", () => {
    const globs = parseAllowlist(readFileSync(join(ROOT, ".public-allowlist"), "utf8"));
    const candidates = [
      "src/app/page.tsx",
      "src/lib/admin/health.ts",
      "public/sw.js",
      "drizzle/0000_init.sql",
      "tests/ops/publish-public.test.ts",
      "scripts/migrate.mjs",
      "scripts/indexnow.mjs",
      "infra/workers/store/src/index.ts",
      "infra/workers/store/package.json",
      "package.json",
      "README.md",
      ".env.example",
      // must stay private
      "infra/workers/store/wrangler.toml",
      "scripts/ops/publish-public-local.sh",
      "scripts/seed.ts",
      "data/seeds/sources.json",
      "docs/contracts.md",
      ".github/workflows/deploy.yml",
      "CLAUDE.md",
      "seo.md",
      "account.md",
      ".public-allowlist",
      ".env.local",
    ];
    const out = selectFiles(candidates, globs);
    for (const f of ["src/app/page.tsx", "infra/workers/store/src/index.ts", "README.md", ".env.example", "package.json", "scripts/indexnow.mjs"]) {
      expect(out).toContain(f);
    }
    for (const f of ["infra/workers/store/wrangler.toml", "scripts/ops/publish-public-local.sh", "scripts/seed.ts", "data/seeds/sources.json", "docs/contracts.md", ".github/workflows/deploy.yml", "CLAUDE.md", "seo.md", "account.md", ".public-allowlist", ".env.local"]) {
      expect(out).not.toContain(f);
    }
  });

  it("parseAllowlist drops comments and blank lines", () => {
    expect(parseAllowlist("# c\n\nsrc/**\n  README.md  \n# x")).toEqual(["src/**", "README.md"]);
  });
});

describe("gate 2: README.md is the only Markdown", () => {
  it("flags every other Markdown file, nested READMEs included", () => {
    expect(markdownViolations(["README.md", "src/a.ts"])).toEqual([]);
    expect(markdownViolations(["README.md", "docs/README.md", "src/notes.MD", "src/post.mdx", "x.markdown"])).toEqual([
      "docs/README.md",
      "src/notes.MD",
      "src/post.mdx",
      "x.markdown",
    ]);
  });
});

describe("gate 3: secret scan", () => {
  const positives: [string, string][] = [
    ["stripe live", fake("sk_" + "live_", 24)],
    ["stripe restricted", fake("rk_" + "live_", 24)],
    ["stripe test", fake("sk_" + "test_", 24)],
    ["webhook secret", fake("wh" + "sec_", 24)],
    ["resend", fake("re" + "_", 30)],
    ["anthropic", fake("sk-" + "ant-", 40)],
    ["postgres url", "postgres" + "ql://user:" + fake("", 20) + "@ep-x.neon.tech/db"],
    ["neon password", fake("np" + "g_", 16)],
    ["github token", fake("gh" + "p_", 36)],
    ["github pat", fake("github" + "_pat_", 40)],
    ["aws key id", "AK" + "IA" + "ABCDEFGHIJKLMNOP"],
    ["google api key", "AI" + "za" + fake("", 35)],
    ["private key", "-----BEGIN " + "PRIVATE KEY-----"],
    ["flowglance ingest", fake("fw_" + "ing_", 20)],
    ["64-hex token", "a1b2c3d4".repeat(8)],
    ["quoted secret assignment", `const STORE_TOKEN = "${fake("", 32)}";`],
    ["json secret", `{"ADMIN_PASSWORD": "${fake("", 24)}"}`],
    ["env line", `INBOX_INGEST_SECRET=${fake("", 40)}`],
  ];
  it.each(positives)("catches %s", (_name, text) => {
    expect(secretFinding(`before\n${text}\nafter`)).not.toBeNull();
  });

  const negatives: [string, string][] = [
    ["env reads", "const STORE_TOKEN = process.env.STORE_TOKEN ?? '';"],
    ["interface field", "  MAIL_WORKER_TOKEN: string;"],
    ["env passthrough", "tokenOk(req.headers.get('authorization'), env.MAIL_WORKER_TOKEN)"],
    ["empty env-example line", "STORE_TOKEN=\nADMIN_PASSWORD=\n"],
    ["yaml secret reference", "VERCEL_TOKEN: ${{ secrets.VERCEL_TOKEN }}"],
    ["git sha", "commit 3f786850e387550fdab836ed7e6dc881de23001b"],
    ["clerk publishable key is public", "pk_" + "live_Y2xlcmsuZXhhbXBsZS5jb20k"],
    ["words containing re_", "const share_component_identifier_value = 1;"],
    ["placeholder", 'STRIPE_SECRET_KEY="<your key>"'],
  ];
  it.each(negatives)("ignores %s", (_name, text) => {
    expect(secretFinding(text)).toBeNull();
  });

  it.skipIf(!PRIVATE_REPO)("the gate script, the allowlist and .env.example pass their own scan", () => {
    for (const f of ["scripts/publish-public.mjs", ".public-allowlist", ".env.example", "README.md"]) {
      expect(secretFinding(readFileSync(join(ROOT, f), "utf8")), f).toBeNull();
    }
  });

  it("binary files are skipped", () => {
    expect(isBinaryPath("public/icons/icon-512.png")).toBe(true);
    expect(isBinaryPath("public/fonts/x.woff2")).toBe(true);
    expect(isBinaryPath("src/app/page.tsx")).toBe(false);
  });
});

describe("end to end (outside git: directory walk)", () => {
  function tree(files: Record<string, string>) {
    const dir = mkdtempSync(join(tmpdir(), "pw-mirror-"));
    for (const [p, body] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, p)), { recursive: true });
      writeFileSync(join(dir, p), body);
    }
    return dir;
  }
  const run = (dir: string) => spawnSync(process.execPath, [SCRIPT, join(dir, "out")], { cwd: dir, encoding: "utf8" });

  it("copies only allowlisted, non-excluded files into an empty directory", () => {
    const dir = tree({
      ".public-allowlist": "src/**\nREADME.md\n.env.example\ndocs/**\nCLAUDE.md\ninfra/workers/*/src/**\ninfra/workers/*/wrangler.toml\n",
      "README.md": "# demo\n",
      ".env.example": "STORE_TOKEN=\n",
      "src/a.ts": "export const a = 1;\n",
      "src/b/c.ts": "export const c = 2;\n",
      "docs/internal.txt": "private\n",
      "CLAUDE.md": "private\n",
      "infra/workers/store/src/index.ts": "export {};\n",
      "infra/workers/store/wrangler.toml": 'account_id = "x"\n',
      ".env.local": "X=1\n",
      "notes.txt": "not listed\n",
    });
    try {
      const r = run(dir);
      expect(r.status, r.stderr).toBe(0);
      const out = join(dir, "out");
      expect(existsSync(join(out, "README.md"))).toBe(true);
      expect(existsSync(join(out, "src/b/c.ts"))).toBe(true);
      expect(existsSync(join(out, "infra/workers/store/src/index.ts"))).toBe(true);
      for (const f of ["docs/internal.txt", "CLAUDE.md", "infra/workers/store/wrangler.toml", ".env.local", "notes.txt", ".public-allowlist"]) {
        expect(existsSync(join(out, f)), f).toBe(false);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails gate 2 on a stray Markdown file and writes nothing", () => {
    const dir = tree({ ".public-allowlist": "src/**\nREADME.md\n", "README.md": "# x\n", "src/NOTES.md": "x\n" });
    try {
      const r = run(dir);
      expect(r.status).toBe(2);
      expect(existsSync(join(dir, "out"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails gate 3 on a secret and writes nothing", () => {
    const dir = tree({ ".public-allowlist": "src/**\nREADME.md\n", "README.md": "# x\n", "src/config.ts": `export const k = "${fake("sk_" + "live_", 24)}";\n` });
    try {
      const r = run(dir);
      expect(r.status).toBe(3);
      expect(existsSync(join(dir, "out"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses to publish without README.md", () => {
    const dir = tree({ ".public-allowlist": "src/**\n", "src/a.ts": "export {};\n" });
    try {
      expect(run(dir).status).toBe(4);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("sample seeds", () => {
  it.skipIf(!PRIVATE_REPO)("ships data/seeds.sample as data/seeds, never the real seed files", () => {
    expect(mirrorPath("data/seeds.sample/brands.json")).toBe("data/seeds/brands.json");
    expect(mirrorPath("src/app/page.tsx")).toBe("src/app/page.tsx");
    expect(isHardExcluded("data/seeds/brands.json")).toBe(true);
    expect(isHardExcluded("data/seeds.sample/brands.json")).toBe(false);
    const globs = parseAllowlist(readFileSync(join(ROOT, ".public-allowlist"), "utf8"));
    expect(selectFiles(["data/seeds/brands.json", "data/seeds.sample/brands.json"], globs)).toEqual(["data/seeds.sample/brands.json"]);
  });
});
