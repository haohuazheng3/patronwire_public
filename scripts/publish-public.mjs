#!/usr/bin/env node
/**
 * Build the public mirror tree (haohuazheng3/patronwire_public) from .public-allowlist into an EMPTY output
 * directory. Direction matters: we start from nothing and copy only files the allowlist names, so a forgotten line
 * means publishing less — never leaking more (git history of a public repo can't be washed).
 *
 * Gates (any failure aborts before anything is written):
 *  1. hard excludes win over the allowlist (internal .md ledgers, env files, workflows, ops scripts, docs, research
 *     data, seeds, published article content, wrangler configs, keys)
 *  2. README.md at the root is the only Markdown file anywhere in the mirror
 *  3. every text file is scanned for secret-looking strings
 *
 * One rename: data/seeds.sample/* (a small public subset, committed for this purpose) is written as data/seeds/* so
 * a clone builds and runs; the real data/seeds/ never leaves (hard exclude).
 *
 *   node scripts/publish-public.mjs <out-dir>     # default ./public-out
 *
 * Candidate files: `git ls-files` when run inside a git checkout (only committed/tracked files — never local junk),
 * otherwise a directory walk (scripts/ops/publish-public-local.sh runs it on a clean `git archive` export).
 * Pure helpers are exported for tests/ops/publish-public.test.ts.
 */
import { readFileSync, readdirSync, statSync, mkdirSync, copyFileSync, rmSync, existsSync } from "node:fs";
import { join, relative, dirname, sep, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

/** Paths that never leave the private repo, whatever the allowlist says. */
export const HARD_EXCLUDE = [
  /^\.github\//,
  /(^|\/)\.env(?!\.example$)[^/]*$/,
  /(^|\/)node_modules\//,
  /^\.next\//,
  /^\.vercel\//,
  /^\.data\//,
  /^\.claude\//,
  /(^|\/)\.wrangler\//,
  /^public-(out|repo)\//,
  /^docs\//,
  /^ops-reports\//,
  /^research\//,
  /^data\/seeds\//,
  // Published article content stays private (global rule). The rest of src/content is code the pages import
  // (blog categories, FAQ and site copy as TS modules), so it ships; the blog loader tolerates a missing posts dir.
  /^src\/content\/blog\/posts\//,
  /^src\/content\/.*\.(md|mdx|markdown)$/i,
  /(^|\/)wrangler\.toml$/,
  /^scripts\/ops\//,
  /(^|\/)account\.md$/i,
  /(^|\/)seo\.md$/i,
  /(^|\/)gsc\.md$/i,
  /(^|\/)CLAUDE\.md$/i,
  /(^|\/)AGENTS\.md$/i,
  /\.pem$/,
  /\.key$/,
  /\.log$/,
  /\.tsbuildinfo$/,
  /(^|\/)\.DS_Store$/,
];

/** Source → mirror path renames, applied after selection (the source path is what the gates and excludes see). */
export const MIRROR_RENAMES = [[/^data\/seeds\.sample\//, "data/seeds/"]];

/** Where a selected file lands in the mirror. */
export function mirrorPath(f) {
  for (const [re, to] of MIRROR_RENAMES) if (re.test(f)) return f.replace(re, to);
  return f;
}

/** Secret-looking strings (gate 3). Keep each specific enough that ordinary code never matches. */
export const SECRET_PATTERNS = [
  /\b[sr]k_live_[A-Za-z0-9]{10,}/, // Stripe secret / restricted keys
  /\bsk_test_[A-Za-z0-9]{10,}/,
  /\bsk_org_[A-Za-z0-9]{10,}/,
  /\bwhsec_[A-Za-z0-9]{10,}/, // Stripe / Clerk (svix) webhook secrets
  /\bre_[A-Za-z0-9_]{20,}/, // Resend
  /\bsk-ant-[A-Za-z0-9_-]{20,}/, // Anthropic
  /\bsk-(?:proj-)?[A-Za-z0-9_-]{40,}/, // OpenAI-style
  /postgres(?:ql)?:\/\/[^\s"'`]+:[^\s"'`]{12,}@/, // connection string with a password
  /\bnpg_[A-Za-z0-9]{12,}/, // Neon password
  /\bgh[pousr]_[A-Za-z0-9]{30,}/, // GitHub tokens
  /\bgithub_pat_[A-Za-z0-9_]{30,}/,
  /\bAKIA[0-9A-Z]{16}\b/, // AWS access key id
  /\bAIza[0-9A-Za-z_-]{35}/, // Google API key (YouTube Data API)
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/, // Slack
  /\bnpm_[A-Za-z0-9]{36}\b/, // npm
  /-----BEGIN (?:RSA |OPENSSH |EC |DSA |ENCRYPTED )?PRIVATE KEY-----/,
  /\bfw_ing_[A-Za-z0-9]{10,}/, // FlowGlance ingest key
  /(?<![0-9a-fA-F])[0-9a-f]{64,}(?![0-9a-fA-F])/, // `openssl rand -hex 32`-style tokens (STORE_TOKEN, INBOX_INGEST_SECRET…)
  // A secret-named key assigned a quoted literal with a digit in it, in code or JSON…
  /(?:SECRET|TOKEN|PASSWORD|API_KEY|PRIVATE_KEY)[A-Z0-9_]*["']?\s*[=:]\s*["'](?=[A-Za-z0-9+/_=.-]*\d)[A-Za-z0-9+/_=.-]{20,}["']/,
  // …or a filled-in env-file line (KEY=value).
  /^[A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD|API_KEY|PRIVATE_KEY)[A-Z0-9_]*=(?=\S*\d)[A-Za-z0-9+/_=.-]{20,}\s*$/m,
];

const BINARY = /\.(png|jpe?g|webp|avif|gif|ico|woff2?|ttf|otf|eot|pdf|mp3|mp4|webm|zip|gz|wasm)$/i;

/**
 * Glob → RegExp, one pass over the characters: `**` crosses directories (`a/**` matches everything under a/,
 * `**\/x` any x), `*` stays inside one segment, `?` is one character.
 */
export function globToRe(g) {
  let re = "";
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === "*" && g[i + 1] === "*") {
      if (g[i + 2] === "/") {
        re += "(?:.*/)?";
        i += 2;
      } else {
        re += ".*";
        i += 1;
      }
    } else if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}

export function parseAllowlist(text) {
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
}

export function isHardExcluded(path) {
  return HARD_EXCLUDE.some((re) => re.test(path));
}

/** Gate 1: allowlisted and not hard-excluded. `files` are repo-relative POSIX paths. */
export function selectFiles(files, globs) {
  const res = globs.map(globToRe);
  return files.filter((f) => res.some((re) => re.test(f)) && !isHardExcluded(f)).sort();
}

/** Gate 2: every Markdown file other than the root README.md. */
export function markdownViolations(selected) {
  return selected.filter((f) => /\.(md|mdx|markdown)$/i.test(f) && f !== "README.md");
}

export function isBinaryPath(path) {
  return BINARY.test(path);
}

/** Gate 3: the first secret pattern a text matches, or null. */
export function secretFinding(text) {
  for (const re of SECRET_PATTERNS) if (re.test(text)) return re;
  return null;
}

function listFiles(root) {
  try {
    const out = execFileSync("git", ["ls-files", "-z", "--cached"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 });
    const top = execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    if (resolve(top) === resolve(root)) return out.split("\0").filter((f) => f && existsSync(join(root, f)));
  } catch {
    /* not a git checkout: walk */
  }
  return walk(root, root);
}

function walk(root, dir, acc = []) {
  for (const e of readdirSync(dir)) {
    if (e === "node_modules" || e === ".git" || e === ".next" || e === ".vercel" || e === "public-out" || e === "public-repo") continue;
    const p = join(dir, e);
    const st = statSync(p);
    if (st.isDirectory()) walk(root, p, acc);
    else acc.push(relative(root, p).split(sep).join("/"));
  }
  return acc;
}

function fail(code, msg) {
  console.error(msg);
  process.exit(code);
}

export function main(argv = process.argv.slice(2), root = process.cwd()) {
  const out = resolve(root, argv[0] || "./public-out");
  if (out === resolve(root)) fail(1, "refusing to write the mirror over the repository itself");
  const globs = parseAllowlist(readFileSync(join(root, ".public-allowlist"), "utf8"));
  const selected = selectFiles(listFiles(root), globs);

  const md = markdownViolations(selected);
  if (md.length) fail(2, `GATE 2: Markdown not allowed in the public mirror (README.md only): ${md.join(", ")}`);
  for (const f of selected) {
    if (isBinaryPath(f)) continue;
    const hit = secretFinding(readFileSync(join(root, f), "utf8"));
    if (hit) fail(3, `GATE 3: secret-looking string in ${f} (${hit})`);
  }
  if (!selected.includes("README.md")) fail(4, "GATE: README.md must be present");
  const dests = selected.map(mirrorPath);
  const clash = dests.find((d, i) => dests.indexOf(d) !== i);
  if (clash) fail(5, `GATE: two files would land on ${clash} in the mirror`);

  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  for (const f of selected) {
    const to = mirrorPath(f);
    mkdirSync(dirname(join(out, to)), { recursive: true });
    copyFileSync(join(root, f), join(out, to));
  }
  console.log(`public tree: ${selected.length} files → ${out}`);
  return selected;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();
