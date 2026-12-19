/**
 * Polite HTTP for the ingest pipeline. Every outbound request of lib/intel goes through a Fetcher:
 *  - identifies itself (env.crawlerUa(), with a /bot page explaining who we are);
 *  - one request at a time per host, ≥ minSpacingMs apart (default 1 s; more when robots.txt sets Crawl-delay).
 *    Host queues, spacing, back-off and robots.txt live in one module-level registry, so every Fetcher in the
 *    process (all stages, the hourly and the daily cycle when they overlap) shares the same per-host schedule;
 *  - at most `concurrency` requests in flight per Fetcher;
 *  - robots.txt fetched once per host (cached ~55 min) and obeyed (group "patronwirebot", else "*");
 *  - redirects are followed here, hop by hop (≤5), and every hop is checked again: never-fetch hosts
 *    (domains.ts:neverFetchReason), the egress guard (http/https on ports 80/443 only, no IP literals or single-label
 *    hosts, and no host that resolves to a loopback / private / link-local / CGNAT / metadata / multicast address),
 *    robots.txt, and the target host's own queue;
 *  - 429 / 503 with Retry-After pause the whole host queue (up to 15 min); a pause past the deadline defers the
 *    request ("deadline"); 429 / 5xx double the host's spacing, successes relax it again;
 *  - conditional GET (ETag / Last-Modified) → `notModified` on 304;
 *  - body capped at maxBytes (default 6 MB) and decoded with the declared / sniffed charset;
 *  - never waits past the run's deadline.
 * No cookies, no JavaScript, no retries on 4xx.
 *
 * DNS is checked before each hop, but the request itself still resolves the name again (Node's fetch offers no
 * public way to pin the checked address), so a host that rebinds between the two lookups is not caught here.
 */
import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import { env } from "@/lib/env";
import { neverFetchReason } from "./domains";
import { ALLOW_ALL, isAllowed, policyFromResponse, type RobotsPolicy } from "./robots";

export const ROBOTS_TOKEN = "patronwirebot";
export const MAX_REDIRECTS = 5;
/** Longest Retry-After we honour by pausing a host (longer asks are capped to this). */
export const RETRY_AFTER_MAX_MS = 15 * 60_000;
const ROBOTS_TTL_MS = 55 * 60_000;
const DNS_TTL_MS = 5 * 60_000;
/** A failed lookup is remembered briefly only: a transient resolver error must not block a host for minutes. */
const DNS_ERROR_TTL_MS = 30_000;
/** Warm instances keep the shared registries across runs: past this many entries, idle / expired ones are dropped. */
const MAX_SHARED_ENTRIES = 5000;
const MAX_BACKOFF_SPACING_MS = 60_000;

export interface FetchOptions {
  method?: "GET" | "HEAD";
  etag?: string | null;
  lastModified?: string | null;
  accept?: string;
  timeoutMs?: number;
  maxBytes?: number;
  /** "manual" returns 3xx responses as-is (used by the link resolver to count hops); "follow" (default) follows
   *  them here, re-checking every hop. */
  redirect?: "follow" | "manual";
  /** Default true. Only API endpoints documented for programmatic use may pass false — none do today. */
  respectRobots?: boolean;
  headers?: Record<string, string>;
  /** Retries on 429 / 5xx / network errors (default 2). */
  retries?: number;
  /** Do not read the body (HEAD-like GET probes). */
  skipBody?: boolean;
}

export interface FetchResult {
  url: string;
  finalUrl: string;
  status: number;
  ok: boolean;
  notModified: boolean;
  robotsBlocked: boolean;
  /** Set when the request (or a redirect hop) was refused before any byte was sent: never-fetch host, egress guard. */
  blocked?: string;
  headers: Headers | null;
  text: string;
  bytes: number;
  truncated: boolean;
  etag: string | null;
  lastModified: string | null;
  contentType: string;
  location: string | null;
  error?: string;
  ms: number;
}

export interface FetcherStats {
  requests: number;
  robotsFetches: number;
  robotsBlocked: number;
  notModified: number;
  errors: number;
  retries: number;
  bytes: number;
  blocked: number;
}

/** Per-host state, shared by every Fetcher that uses the same registry (the module-level one by default). */
export interface HostState {
  chain: Promise<void>;
  /** No request to this host starts before this instant (spacing, Retry-After pauses). */
  nextAt: number;
  /** robots.txt Crawl-delay, ms (0 = none). */
  crawlDelayMs: number;
  /** Adaptive spacing after 429 / 5xx (0 = none). */
  backoffMs: number;
  robots: RobotsPolicy | Promise<RobotsPolicy> | null;
  robotsAt: number;
  /** Requests queued or running on this host (an entry with work pending is never pruned). */
  pending?: number;
}

export type HostRegistry = Map<string, HostState>;
export type Lookup = (hostname: string) => Promise<string[]>;

const sharedHosts: HostRegistry = new Map();
const dnsCache = new Map<string, { at: number; addrs: string[] | null; error: string | null }>();

/** Drop idle hosts (nothing scheduled, no pause pending, robots.txt expired) so a warm instance stays bounded. */
function pruneHosts(hosts: HostRegistry): void {
  const now = Date.now();
  for (const [k, v] of hosts) if (!v.pending && v.nextAt < now && !(v.robots instanceof Promise) && now - v.robotsAt > ROBOTS_TTL_MS) hosts.delete(k);
}

/** A fresh registry (tests, or a caller that must not share host state). */
export function createHostRegistry(): HostRegistry {
  return new Map();
}

/** Forget the shared host state and DNS cache (tests). */
export function resetSharedFetchState(): void {
  sharedHosts.clear();
  dnsCache.clear();
}

const DEFAULT_MAX_BYTES = 6 * 1024 * 1024;

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, Math.max(0, ms)));
}

function v4Private(ip: string): boolean {
  const p = ip.split(".").map(Number);
  if (p.length !== 4 || p.some((x) => !Number.isInteger(x) || x < 0 || x > 255)) return true;
  const [a, b, c] = p;
  return (
    a === 0 || // "this network"
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // CGNAT
    (a === 169 && b === 254) || // link-local, cloud metadata (169.254.169.254)
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) || // IETF assignments, TEST-NET-1
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    (a === 198 && b === 51 && c === 100) || // TEST-NET-2
    (a === 203 && b === 0 && c === 113) || // TEST-NET-3
    a >= 224 // multicast, reserved, broadcast
  );
}

function expandV6(ip: string): number[] | null {
  let s = ip.toLowerCase().replace(/^\[|\]$/g, "");
  const zone = s.indexOf("%");
  if (zone >= 0) s = s.slice(0, zone);
  let tail: number[] = [];
  const v4 = /(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(s);
  if (v4) {
    const q = v4[1].split(".").map(Number);
    tail = [(q[0] << 8) | q[1], (q[2] << 8) | q[3]];
    s = s.slice(0, -v4[1].length);
    if (s.endsWith(":") && !s.endsWith("::")) s = s.slice(0, -1);
  }
  const parts = s.split("::");
  if (parts.length > 2) return null;
  const hex = (x: string) => (x ? x.split(":").map((g) => parseInt(g, 16)) : []);
  const head = hex(parts[0]);
  const rest = parts.length === 2 ? hex(parts[1]) : null;
  const known = head.length + (rest?.length ?? 0) + tail.length;
  if ([...head, ...(rest ?? [])].some((g) => !Number.isFinite(g) || g < 0 || g > 0xffff)) return null;
  if (rest === null) return known === 8 ? [...head, ...tail] : null;
  if (known > 7) return null;
  return [...head, ...new Array<number>(8 - known).fill(0), ...rest, ...tail];
}

/**
 * True for any address a crawler must not reach: loopback, RFC 1918, link-local, CGNAT, cloud metadata,
 * documentation / benchmark ranges, multicast, unspecified; IPv6 ULA (fc00::/7), link-local, site-local, multicast,
 * and IPv4 embedded in IPv6 (mapped, compatible, NAT64, 6to4) by the embedded address. Unparseable = private.
 */
export function isPrivateAddress(ip: string): boolean {
  const kind = isIP(ip.replace(/^\[|\]$/g, "").replace(/%.*$/, ""));
  if (kind === 4) return v4Private(ip);
  if (kind !== 6) return true;
  const g = expandV6(ip);
  if (!g) return true;
  const embedded = (hi: number, lo: number) => v4Private(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  const zeros = (from: number, to: number) => g.slice(from, to).every((x) => x === 0);
  if (zeros(0, 8)) return true; // ::
  if (zeros(0, 7) && g[7] === 1) return true; // ::1
  if ((g[0] & 0xfe00) === 0xfc00) return true; // ULA (incl. fd00:ec2::254)
  if ((g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xffc0) === 0xfec0) return true; // link-local, site-local
  if ((g[0] & 0xff00) === 0xff00) return true; // multicast
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // documentation
  if (g[0] === 0x0100 && zeros(1, 4)) return true; // discard
  if (zeros(0, 5) && g[5] === 0xffff) return embedded(g[6], g[7]); // ::ffff:a.b.c.d
  if (zeros(0, 6)) return embedded(g[6], g[7]); // ::a.b.c.d (deprecated)
  if (g[0] === 0x64 && g[1] === 0xff9b && zeros(2, 6)) return embedded(g[6], g[7]); // NAT64
  if (g[0] === 0x2002) return embedded(g[1], g[2]); // 6to4
  return false;
}

/** Why a URL may not leave the egress guard by its shape alone (scheme, port, host form); null = check DNS next. */
export function egressShapeProblem(u: URL): string | null {
  if (u.protocol !== "http:" && u.protocol !== "https:") return "scheme";
  if (u.port && u.port !== "80" && u.port !== "443") return "port";
  if (u.username || u.password) return "credentials in url";
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  if (isIP(host.replace(/^\[|\]$/g, ""))) return "ip literal";
  if (!host.includes(".")) return "single-label host";
  if (/(?:^|\.)(?:localhost|local|internal|home\.arpa)$/.test(host)) return "internal name";
  return null;
}

async function defaultLookup(hostname: string): Promise<string[]> {
  const res = await dnsLookup(hostname, { all: true, verbatim: true });
  return res.map((r) => r.address);
}

/** Charset from a Content-Type header, a BOM, an XML declaration or an HTML meta tag. */
export function sniffCharset(contentType: string, head: Uint8Array): string {
  const m = /charset\s*=\s*["']?([\w.:-]+)/i.exec(contentType);
  if (m) return m[1].toLowerCase();
  if (head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf) return "utf-8";
  if (head[0] === 0xff && head[1] === 0xfe) return "utf-16le";
  if (head[0] === 0xfe && head[1] === 0xff) return "utf-16be";
  const ascii = new TextDecoder("latin1").decode(head.subarray(0, 2048));
  const x = /<\?xml[^>]*encoding\s*=\s*["']([\w.:-]+)["']/i.exec(ascii);
  if (x) return x[1].toLowerCase();
  const h = /<meta[^>]+charset\s*=\s*["']?([\w.:-]+)/i.exec(ascii);
  if (h) return h[1].toLowerCase();
  return "utf-8";
}

export function decodeBody(buf: Uint8Array, contentType: string): string {
  const cs = sniffCharset(contentType, buf);
  try {
    return new TextDecoder(cs, { fatal: false }).decode(buf);
  } catch {
    return new TextDecoder("utf-8").decode(buf);
  }
}

function retryAfterMs(h: Headers | null): number | null {
  const v = h?.get("retry-after");
  if (!v) return null;
  const n = Number(v);
  if (Number.isFinite(n)) return Math.max(0, n * 1000);
  const t = Date.parse(v);
  return Number.isFinite(t) ? Math.max(0, t - Date.now()) : null;
}

const isRedirect = (status: number) => status === 301 || status === 302 || status === 303 || status === 307 || status === 308;

export class Fetcher {
  readonly ua: string;
  readonly stats: FetcherStats = { requests: 0, robotsFetches: 0, robotsBlocked: 0, notModified: 0, errors: 0, retries: 0, bytes: 0, blocked: 0 };
  private readonly hosts: HostRegistry;
  private readonly minSpacingMs: number;
  private readonly maxCrawlDelayMs: number;
  private readonly concurrency: number;
  private readonly lookup: Lookup;
  private readonly cacheDns: boolean;
  private active = 0;
  private readonly waiters: (() => void)[] = [];
  deadline: number;

  constructor(opts: { deadline?: number; minSpacingMs?: number; concurrency?: number; maxCrawlDelayMs?: number; ua?: string; hosts?: HostRegistry; lookup?: Lookup } = {}) {
    this.ua = opts.ua ?? env.crawlerUa();
    this.minSpacingMs = opts.minSpacingMs ?? 1000;
    this.concurrency = opts.concurrency ?? 8;
    this.maxCrawlDelayMs = opts.maxCrawlDelayMs ?? 20_000;
    this.deadline = opts.deadline ?? Date.now() + 10 * 60_000;
    this.hosts = opts.hosts ?? sharedHosts;
    this.lookup = opts.lookup ?? defaultLookup;
    this.cacheDns = !opts.lookup;
  }

  remainingMs(): number {
    return this.deadline - Date.now();
  }

  private host(h: string): HostState {
    let s = this.hosts.get(h);
    if (!s) {
      if (this.hosts.size >= MAX_SHARED_ENTRIES) pruneHosts(this.hosts);
      s = { chain: Promise.resolve(), nextAt: 0, crawlDelayMs: 0, backoffMs: 0, robots: null, robotsAt: 0 };
      this.hosts.set(h, s);
    }
    return s;
  }

  private async acquire(): Promise<void> {
    if (this.active < this.concurrency) {
      this.active++;
      return;
    }
    await new Promise<void>((r) => this.waiters.push(r));
    this.active++;
  }

  private release(): void {
    this.active--;
    const next = this.waiters.shift();
    if (next) next();
  }

  /** Run `fn` in the host's serial queue, spaced from the previous request to that host (by any Fetcher). */
  private schedule<T>(host: string, fn: () => Promise<T>): Promise<T> {
    const st = this.host(host);
    st.pending = (st.pending ?? 0) + 1;
    const run = st.chain.then(async () => {
      const wait = st.nextAt - Date.now();
      if (wait > 0) {
        if (Date.now() + wait > this.deadline) throw new DeadlineError();
        await sleep(wait);
      }
      await this.acquire();
      try {
        return await fn();
      } finally {
        this.release();
        st.nextAt = Math.max(st.nextAt, Date.now() + this.spacingFor(host));
      }
    });
    const settle = () => {
      st.pending = Math.max(0, (st.pending ?? 1) - 1);
    };
    st.chain = run.then(settle, settle);
    return run;
  }

  /** Egress guard for one URL: never-fetch hosts, URL shape, then every address the name resolves to. */
  async guard(u: URL): Promise<string | null> {
    const nf = neverFetchReason(u.toString());
    if (nf) return `never-fetch: ${nf}`;
    const shape = egressShapeProblem(u);
    if (shape) return `refused: ${shape}`;
    const host = u.hostname.toLowerCase().replace(/\.$/, "");
    let entry = this.cacheDns ? dnsCache.get(host) : undefined;
    if (!entry || Date.now() - entry.at > (entry.error !== null ? DNS_ERROR_TTL_MS : DNS_TTL_MS)) {
      try {
        const addrs = await this.lookup(host);
        entry = { at: Date.now(), addrs, error: null };
      } catch (e) {
        entry = { at: Date.now(), addrs: null, error: e instanceof Error ? e.message : String(e) };
      }
      if (this.cacheDns) {
        if (dnsCache.size >= MAX_SHARED_ENTRIES) for (const [k, v] of dnsCache) if (Date.now() - v.at > DNS_TTL_MS) dnsCache.delete(k);
        if (dnsCache.size >= MAX_SHARED_ENTRIES) dnsCache.clear();
        dnsCache.set(host, entry);
      }
    }
    if (entry.error !== null) throw new LookupError(entry.error);
    if (!entry.addrs?.length) throw new LookupError(`getaddrinfo ENOTFOUND ${host}`);
    if (entry.addrs.some(isPrivateAddress)) return "refused: private address";
    return null;
  }

  /** robots.txt for a host (fetched once per ~55 min, through the same host queue, redirects re-guarded). */
  async robotsFor(origin: URL): Promise<RobotsPolicy> {
    const st = this.host(origin.host);
    if (st.robots && (st.robots instanceof Promise || Date.now() - st.robotsAt < ROBOTS_TTL_MS)) return st.robots;
    const p = (async (): Promise<RobotsPolicy> => {
      try {
        let target = new URL(`${origin.protocol}//${origin.host}/robots.txt`);
        let res: FetchResult | null = null;
        for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
          if (await this.guard(target)) return ALLOW_ALL; // the policy host itself is reached only if allowed
          const t = target;
          res = await this.schedule(t.host, () => this.raw(t.toString(), { timeoutMs: 10_000, maxBytes: 512 * 1024, accept: "text/plain,*/*;q=0.5" }));
          if (!isRedirect(res.status) || !res.location) break;
          target = new URL(res.location, target);
        }
        this.stats.robotsFetches++;
        const policy = policyFromResponse(!res || res.error ? 0 : isRedirect(res.status) ? 404 : res.status, res?.text ?? "", ROBOTS_TOKEN);
        st.crawlDelayMs = policy.crawlDelay != null ? policy.crawlDelay * 1000 : 0;
        return policy;
      } catch {
        return ALLOW_ALL;
      }
    })();
    st.robots = p;
    const done = await p;
    st.robots = done;
    st.robotsAt = Date.now();
    return done;
  }

  /** May we fetch this URL under robots.txt? (Fetches robots.txt if needed.) */
  async allowed(url: string): Promise<boolean> {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      return false;
    }
    const policy = await this.robotsFor(u);
    return isAllowed(policy, `${u.pathname}${u.search}`);
  }

  /** Spacing for a host (ms): our minimum, robots.txt Crawl-delay (capped), adaptive back-off — the largest. */
  spacingFor(host: string): number {
    const st = this.host(host);
    return Math.max(this.minSpacingMs, Math.min(this.maxCrawlDelayMs, st.crawlDelayMs), st.backoffMs);
  }

  async fetch(url: string, opts: FetchOptions = {}): Promise<FetchResult> {
    const t0 = Date.now();
    const follow = (opts.redirect ?? "follow") === "follow";
    let current = url;
    for (let hop = 0; ; hop++) {
      const res = await this.fetchOnce(current, opts, t0);
      if (!follow || !isRedirect(res.status) || !res.location) {
        res.url = url;
        res.finalUrl = current;
        res.ms = Date.now() - t0;
        return res;
      }
      if (hop >= MAX_REDIRECTS) return { ...this.failed(url, "too many redirects", t0), finalUrl: current, status: res.status };
      let next: URL;
      try {
        next = new URL(res.location, current);
      } catch {
        return { ...this.failed(url, "bad redirect", t0), finalUrl: current, status: res.status };
      }
      next.hash = "";
      if (next.toString() === current) return { ...this.failed(url, "redirect loop", t0), finalUrl: current, status: res.status };
      current = next.toString();
    }
  }

  /** One URL, no redirect following: guard, robots, host queue, retries with back-off. */
  private async fetchOnce(url: string, opts: FetchOptions, t0: number): Promise<FetchResult> {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      return this.failed(url, "bad url", t0);
    }
    if (Date.now() >= this.deadline) return this.failed(url, "deadline", t0);
    let refused: string | null;
    try {
      refused = await this.guard(u);
    } catch (e) {
      this.stats.errors++;
      return this.failed(url, `fetch failed: ${e instanceof Error ? e.message : String(e)}`.slice(0, 200), t0);
    }
    if (refused) {
      this.stats.blocked++;
      return { ...this.failed(url, refused, t0), blocked: refused };
    }
    if (opts.respectRobots !== false) {
      const ok = await this.allowed(url);
      if (!ok) {
        this.stats.robotsBlocked++;
        return { ...this.failed(url, "robots.txt disallows", t0), robotsBlocked: true };
      }
    }
    const retries = opts.retries ?? 2;
    const st = this.host(u.host);
    let attempt = 0;
    let last: FetchResult | null = null;
    while (attempt <= retries) {
      try {
        last = await this.schedule(u.host, () => this.raw(url, opts));
      } catch (e) {
        if (e instanceof DeadlineError) return this.failed(url, "deadline", t0);
        last = this.failed(url, e instanceof Error ? e.message : String(e), t0);
      }
      const status = last.status;
      if (!last.error && status > 0 && status < 400) st.backoffMs = st.backoffMs > this.minSpacingMs ? Math.round(st.backoffMs / 2) : 0;
      if (status === 429 || status >= 500) st.backoffMs = Math.min(Math.max(st.backoffMs * 2, this.minSpacingMs * 2, 2000), MAX_BACKOFF_SPACING_MS);
      const retryable = last.error ? !/robots|deadline|too large|bad url|ENOTFOUND/.test(last.error) : status === 429 || status >= 500;
      const ra = status === 429 || status === 503 ? retryAfterMs(last.headers) : null;
      if (ra !== null) {
        // The host asked for a pause: nobody (no Fetcher, no stage) sends it anything before then.
        const until = Date.now() + Math.min(ra, RETRY_AFTER_MAX_MS);
        st.nextAt = Math.max(st.nextAt, until);
        if (until > this.deadline) return this.failed(url, "deadline", t0);
      }
      if (!retryable || attempt === retries) break;
      attempt++;
      this.stats.retries++;
      const backoff = ra ?? Math.min(2000 * 2 ** (attempt - 1), 60_000);
      if (Date.now() + backoff > this.deadline) break;
      st.nextAt = Math.max(st.nextAt, Date.now() + Math.min(backoff, RETRY_AFTER_MAX_MS));
    }
    const res = last as FetchResult;
    res.ms = Date.now() - t0;
    if (res.notModified) this.stats.notModified++;
    if (res.error || res.status >= 400) this.stats.errors++;
    return res;
  }

  private failed(url: string, error: string, t0: number): FetchResult {
    return { url, finalUrl: url, status: 0, ok: false, notModified: false, robotsBlocked: false, headers: null, text: "", bytes: 0, truncated: false, etag: null, lastModified: null, contentType: "", location: null, error, ms: Date.now() - t0 };
  }

  /** One HTTP exchange (no queueing, no robots, never follows a redirect). */
  private async raw(url: string, opts: FetchOptions): Promise<FetchResult> {
    const t0 = Date.now();
    const timeoutMs = Math.max(1000, Math.min(opts.timeoutMs ?? 20_000, this.deadline - Date.now()));
    const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
    const headers: Record<string, string> = {
      "user-agent": this.ua,
      accept: opts.accept ?? "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "accept-language": "en-US,en;q=0.8",
      ...(opts.headers ?? {}),
    };
    if (opts.etag) headers["if-none-match"] = opts.etag;
    if (opts.lastModified) headers["if-modified-since"] = opts.lastModified;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    this.stats.requests++;
    try {
      const res = await fetch(url, { method: opts.method ?? "GET", headers, redirect: "manual", signal: ctrl.signal, cache: "no-store" });
      const contentType = res.headers.get("content-type") ?? "";
      const base: FetchResult = {
        url,
        finalUrl: url,
        status: res.status,
        ok: res.ok,
        notModified: res.status === 304,
        robotsBlocked: false,
        headers: res.headers,
        text: "",
        bytes: 0,
        truncated: false,
        etag: res.headers.get("etag"),
        lastModified: res.headers.get("last-modified"),
        contentType,
        location: res.headers.get("location"),
        ms: 0,
      };
      if (opts.method === "HEAD" || opts.skipBody || res.status === 304 || (isRedirect(res.status) && base.location) || !res.body) {
        try {
          await res.body?.cancel();
        } catch {
          /* ignore */
        }
        base.ms = Date.now() - t0;
        return base;
      }
      const declared = Number(res.headers.get("content-length") ?? "0");
      if (declared > maxBytes * 4) {
        await res.body.cancel();
        return { ...base, ok: false, error: "too large", ms: Date.now() - t0 };
      }
      const reader = res.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      let truncated = false;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (total + value.byteLength > maxBytes) {
          chunks.push(value.subarray(0, maxBytes - total));
          total = maxBytes;
          truncated = true;
          try {
            await reader.cancel();
          } catch {
            /* ignore */
          }
          break;
        }
        chunks.push(value);
        total += value.byteLength;
      }
      const buf = new Uint8Array(total);
      let off = 0;
      for (const c of chunks) {
        buf.set(c, off);
        off += c.byteLength;
      }
      this.stats.bytes += total;
      base.text = decodeBody(buf, contentType);
      base.bytes = total;
      base.truncated = truncated;
      base.ms = Date.now() - t0;
      return base;
    } catch (e) {
      const msg = ctrl.signal.aborted ? "timeout" : e instanceof Error ? (e.cause instanceof Error ? `${e.message}: ${e.cause.message}` : e.message) : String(e);
      return this.failed(url, msg.slice(0, 200), t0);
    } finally {
      clearTimeout(timer);
    }
  }
}

export class DeadlineError extends Error {
  constructor() {
    super("deadline");
  }
}

/** DNS failure while guarding a hop (message keeps Node's "getaddrinfo ENOTFOUND host" form). */
export class LookupError extends Error {}
