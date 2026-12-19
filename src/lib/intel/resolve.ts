/**
 * Link resolution: a shortener / tracking link in a sponsor position is followed ONCE to its landing page, and the
 * result is cached forever in link_resolutions (keyed by sha1 of the URL) — affiliate redirects count clicks, so we
 * never re-resolve. HEAD first, GET (small body) when HEAD is refused, at most 10 hops, meta refresh and trivial JS
 * redirects followed. Affiliate links whose destination is in the URL (Awin ued=, CJ url=…) and onelink / app links
 * never cost a request (lib/intel/domains.ts maps them statically). Neither do Impact / PartnerStack links (mapped
 * by fingerprint), hosts on the never-fetch list (domains.ts:neverFetchReason), creator infrastructure reached
 * through a redirect (YouTube, LinkedIn, Substack…: the landing domain is known without asking it) or addresses
 * without a registrable domain (IP literals, single-label hosts). The Fetcher enforces the same rules per hop.
 *
 * Budget: each run passes a per-run cap; when it runs out, unresolved URLs are queued (final_url NULL) and the
 * hourly backlog stage resolves them later. Callers must not advance their watermark past an item with queued links.
 */
import { inArray, isNull, and, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { classifyUrl, isForwardingInfra, neverFetchReason, registrableDomain, staticBrandDomain } from "./domains";
import type { Fetcher } from "./fetcher";
import { decodeEntities, openTags, sha1 } from "./text";

export const MAX_HOPS = 10;
/** link_resolutions.status for a URL we refused to request (no registrable domain, private address). */
export const STATUS_REFUSED = -3;

export interface ResolveBudget {
  /** Requests-worth of resolutions this run may still spend (one resolution ≈ 1–3 requests). */
  remaining: number;
}

export interface Resolution {
  url: string;
  finalUrl: string | null;
  finalDomain: string | null;
  hops: number;
  status: number | null;
}

/** `<meta http-equiv="refresh" content="0; url=…">` target, absolute. */
export function metaRefreshTarget(html: string, base: string): string | null {
  // The head of the page only (a redirect stub's meta refresh is near the top), one tokenizer walk: linear.
  for (const t of openTags(html.slice(0, 64 * 1024), "meta")) {
    if (!/http-equiv\s*=\s*["']?refresh\b/i.test(t.attrs)) continue;
    const c = /content\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(t.attrs);
    if (!c) return null;
    const u = /url\s*=\s*['"]?([^'";]+)/i.exec(decodeEntities(c[1] ?? c[2] ?? ""));
    return u ? absolute(u[1].trim(), base) : null;
  }
  return null;
}

/** `window.location = "…"`, `location.href='…'`, `location.replace("…")` in a tiny redirect page. */
export function jsRedirectTarget(html: string, base: string): string | null {
  if (html.length > 20_000) return null; // real pages are not redirect stubs
  const m =
    /(?:window\.|document\.|top\.)?location(?:\.href)?\s*=\s*["']([^"']+)["']/i.exec(html) ??
    /location\.(?:replace|assign)\(\s*["']([^"']+)["']\s*\)/i.exec(html);
  return m ? absolute(decodeEntities(m[1]), base) : null;
}

function absolute(u: string, base: string): string | null {
  try {
    const x = new URL(u, base);
    return x.protocol === "http:" || x.protocol === "https:" ? x.toString() : null;
  } catch {
    return null;
  }
}

/** Follow one URL to its landing page (no caching). */
export async function resolveOne(url: string, f: Fetcher): Promise<Resolution> {
  let current = url;
  let status: number | null = null;
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    // Static knowledge first: an affiliate URL carrying its destination, or a brand domain (stop here).
    const cls = classifyUrl(current, []);
    if (hop > 0 && cls.type === "brand") return done(url, current, hop, status ?? 200);
    if (cls.type === "affiliate" && cls.destination) {
      current = cls.destination;
      continue;
    }
    if (cls.type === "affiliate" && !cls.resolve) {
      const d = staticBrandDomain(cls);
      return { url, finalUrl: current, finalDomain: d, hops: hop, status: status ?? 200 };
    }
    // Never requested: no registrable domain (IP literal / single-label host), a never-fetch host, or creator
    // infrastructure reached through a redirect (its domain is the answer; asking it adds nothing) — except hosts
    // that only forward (a click-tracker or store host between a shortener and the brand), which are followed.
    if (cls.type === "infra" && cls.reason === "no-domain") return { url, finalUrl: null, finalDomain: null, hops: hop, status: STATUS_REFUSED };
    if (neverFetchReason(current) !== null || (hop > 0 && cls.type === "infra" && !isForwardingInfra(current))) return done(url, current, hop, status ?? 200);
    let r = await f.fetch(current, { method: "HEAD", redirect: "manual", timeoutMs: 10_000, retries: 1, skipBody: true });
    if (r.robotsBlocked) return { url, finalUrl: null, finalDomain: null, hops: hop, status: -2 };
    if (r.blocked) return { url, finalUrl: null, finalDomain: null, hops: hop, status: STATUS_REFUSED };
    if (r.error === "deadline") return { url, finalUrl: null, finalDomain: null, hops: hop, status: null };
    if (r.status === 405 || r.status === 403 || r.status === 400 || r.status === 501 || r.status === 404 || r.status === 0) {
      r = await f.fetch(current, { method: "GET", redirect: "manual", timeoutMs: 12_000, retries: 1, maxBytes: 256 * 1024, accept: "text/html,*/*;q=0.5" });
      if (r.error === "deadline") return { url, finalUrl: null, finalDomain: null, hops: hop, status: null };
      if (r.robotsBlocked) return { url, finalUrl: null, finalDomain: null, hops: hop, status: -2 };
    }
    status = r.status;
    if (r.status >= 300 && r.status < 400 && r.location) {
      const next = absolute(r.location, current);
      if (!next || next === current) break;
      current = next;
      continue;
    }
    if (r.status >= 200 && r.status < 300) {
      if (r.text && /html/i.test(r.contentType)) {
        const next = metaRefreshTarget(r.text, current) ?? jsRedirectTarget(r.text, current);
        if (next && next !== current) {
          current = next;
          continue;
        }
      } else if (!r.text && hop < MAX_HOPS && classifyUrl(current, []).type === "shortener") {
        // HEAD 200 on a shortener: some answer HEAD with the interstitial; try a GET for meta refresh.
        const g = await f.fetch(current, { method: "GET", redirect: "manual", timeoutMs: 12_000, retries: 1, maxBytes: 256 * 1024 });
        if (g.status >= 300 && g.status < 400 && g.location) {
          const next = absolute(g.location, current);
          if (next && next !== current) {
            current = next;
            continue;
          }
        }
        const next = g.text ? metaRefreshTarget(g.text, current) ?? jsRedirectTarget(g.text, current) : null;
        if (next && next !== current) {
          current = next;
          continue;
        }
      }
      return done(url, current, hop, r.status);
    }
    // 4xx/5xx at a non-shortener host: the landing domain is still known.
    if (classifyUrl(current, []).type === "brand") return done(url, current, hop, r.status);
    return { url, finalUrl: null, finalDomain: null, hops: hop, status: r.status };
  }
  return done(url, current, MAX_HOPS, status);
}

function done(url: string, finalUrl: string, hops: number, status: number | null): Resolution {
  const cls = classifyUrl(finalUrl, []);
  const domain = staticBrandDomain(cls) ?? (cls.type === "infra" || cls.type === "shortener" ? registrableDomain(finalUrl) : null);
  return { url, finalUrl, finalDomain: domain, hops, status };
}

export function urlHash(url: string): string {
  return sha1(url);
}

/**
 * Resolve a set of raw URLs through the cache. Returns raw → final URL for everything resolved (now or before).
 * `pending` lists URLs that are still unresolved (queued for the backlog).
 */
export async function resolveLinks(urls: string[], f: Fetcher, budget: ResolveBudget): Promise<{ resolved: Map<string, string>; pending: string[] }> {
  const resolved = new Map<string, string>();
  const unique = [...new Set(urls.map((u) => u.trim()).filter((u) => /^https?:\/\//i.test(u)))];
  if (!unique.length) return { resolved, pending: [] };
  const hashes = unique.map(urlHash);
  const rows = await db()
    .select({ urlHash: schema.linkResolutions.urlHash, finalUrl: schema.linkResolutions.finalUrl, status: schema.linkResolutions.status })
    .from(schema.linkResolutions)
    .where(inArray(schema.linkResolutions.urlHash, hashes));
  const byHash = new Map(rows.map((r) => [r.urlHash, r]));
  const todo: string[] = [];
  const pending: string[] = [];
  for (const u of unique) {
    const row = byHash.get(urlHash(u));
    if (row?.finalUrl) resolved.set(u, row.finalUrl);
    else if (row && row.status !== null) continue; // tried and failed: never retried automatically
    else todo.push(u);
  }
  const results: Resolution[] = [];
  for (const u of todo) {
    if (budget.remaining <= 0 || f.remainingMs() < 15_000) {
      pending.push(u);
      continue;
    }
    budget.remaining--;
    const r = await resolveOne(u, f);
    if (r.finalUrl === null && r.status === null) pending.push(u); // deadline: retry later
    else results.push(r);
    if (r.finalUrl) resolved.set(u, r.finalUrl);
  }
  await saveResolutions(results, pending);
  return { resolved, pending };
}

async function saveResolutions(results: Resolution[], pending: string[]): Promise<void> {
  const values = [
    ...results.map((r) => ({ urlHash: urlHash(r.url), url: r.url.slice(0, 2000), finalUrl: r.finalUrl?.slice(0, 2000) ?? null, finalDomain: r.finalDomain, hops: r.hops, status: r.status })),
    ...pending.map((u) => ({ urlHash: urlHash(u), url: u.slice(0, 2000), finalUrl: null, finalDomain: null, hops: 0, status: null })),
  ];
  if (!values.length) return;
  await db()
    .insert(schema.linkResolutions)
    .values(values)
    .onConflictDoUpdate({
      target: schema.linkResolutions.urlHash,
      set: {
        finalUrl: sql`coalesce(excluded.final_url, ${schema.linkResolutions.finalUrl})`,
        finalDomain: sql`coalesce(excluded.final_domain, ${schema.linkResolutions.finalDomain})`,
        hops: sql`excluded.hops`,
        status: sql`coalesce(excluded.status, ${schema.linkResolutions.status})`,
        resolvedAt: sql`now()`,
      },
    });
}

/** Hourly: resolve queued links (final_url NULL, never attempted). */
export async function resolveBacklog(f: Fetcher, max: number): Promise<{ resolved: number; failed: number; left: number }> {
  const rows = await db()
    .select({ url: schema.linkResolutions.url })
    .from(schema.linkResolutions)
    .where(and(isNull(schema.linkResolutions.finalUrl), isNull(schema.linkResolutions.status)))
    .orderBy(schema.linkResolutions.resolvedAt)
    .limit(max);
  const budget = { remaining: max };
  const { resolved, pending } = await resolveLinks(
    rows.map((r) => r.url),
    f,
    budget,
  );
  return { resolved: resolved.size, failed: rows.length - resolved.size - pending.length, left: pending.length };
}
