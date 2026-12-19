/**
 * robots.txt (RFC 9309) for our crawler: the group for our product token ("patronwirebot") or, failing that, "*";
 * Allow / Disallow with "*" and "$" wildcards, longest match wins, Allow wins ties; Crawl-delay (non-standard but
 * widely used) honoured as a minimum spacing between requests to that host.
 *
 * Status handling (RFC 9309 §2.3.1): 2xx → parse; 4xx → no restrictions ("unavailable"); 5xx / network error →
 * assume complete disallow for this run ("unreachable"). Pure module.
 */

export interface RobotsRule {
  allow: boolean;
  pattern: string;
  re: RegExp;
  len: number;
}

export interface RobotsPolicy {
  /** Every path disallowed (unreachable robots.txt). */
  disallowAll: boolean;
  rules: RobotsRule[];
  /** Seconds, when the matching group sets one. */
  crawlDelay: number | null;
  sitemaps: string[];
}

export const ALLOW_ALL: RobotsPolicy = { disallowAll: false, rules: [], crawlDelay: null, sitemaps: [] };
export const DISALLOW_ALL: RobotsPolicy = { disallowAll: true, rules: [], crawlDelay: null, sitemaps: [] };

function patternToRegExp(p: string): RegExp {
  const anchored = p.endsWith("$");
  const body = (anchored ? p.slice(0, -1) : p)
    .split("*")
    .map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${body}${anchored ? "$" : ""}`);
}

/** Percent-encode the way crawlers compare paths: decode safe octets, keep reserved ones encoded. */
function normalisePath(p: string): string {
  try {
    return p.replace(/%[0-9a-f]{2}/gi, (m) => {
      const c = String.fromCharCode(parseInt(m.slice(1), 16));
      return /[A-Za-z0-9\-._~]/.test(c) ? c : m.toUpperCase();
    });
  } catch {
    return p;
  }
}

/**
 * Parse robots.txt text for the given product token (lower-case, e.g. "patronwirebot").
 * Groups: consecutive user-agent lines share the following rules. If any group names our token, only those groups
 * apply; otherwise the "*" groups apply.
 */
export function parseRobots(text: string, token: string): RobotsPolicy {
  const tok = token.toLowerCase();
  type Group = { agents: string[]; rules: RobotsRule[]; delay: number | null };
  const groups: Group[] = [];
  const sitemaps: string[] = [];
  let cur: Group | null = null;
  let lastWasAgent = false;
  for (const raw of text.split(/\r?\n|\r/)) {
    const line = raw.replace(/#.*$/, "").trim();
    if (!line) continue;
    const idx = line.indexOf(":");
    if (idx < 0) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();
    if (key === "user-agent") {
      if (!cur || !lastWasAgent) {
        cur = { agents: [], rules: [], delay: null };
        groups.push(cur);
      }
      cur.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (key === "sitemap") {
      if (value) sitemaps.push(value);
      continue;
    }
    if (!cur) continue;
    if (key === "allow" || key === "disallow") {
      if (!value) continue; // "Disallow:" (empty) = no restriction
      const pattern = normalisePath(value);
      cur.rules.push({ allow: key === "allow", pattern, re: patternToRegExp(pattern), len: pattern.replace(/\*/g, "").length });
    } else if (key === "crawl-delay") {
      const n = Number(value);
      if (Number.isFinite(n) && n >= 0) cur.delay = n;
    }
  }
  const ours = groups.filter((g) => g.agents.some((a) => a !== "*" && a.length >= 3 && (tok === a || tok.startsWith(a))));
  const chosen = ours.length ? ours : groups.filter((g) => g.agents.includes("*"));
  const rules = chosen.flatMap((g) => g.rules);
  const delays = chosen.map((g) => g.delay).filter((d): d is number => d != null);
  return { disallowAll: false, rules, crawlDelay: delays.length ? Math.max(...delays) : null, sitemaps };
}

/** May we fetch this path (+query)? */
export function isAllowed(policy: RobotsPolicy, pathWithQuery: string): boolean {
  if (policy.disallowAll) return false;
  const path = normalisePath(pathWithQuery || "/");
  if (path === "/robots.txt") return true;
  let best: RobotsRule | null = null;
  for (const r of policy.rules) {
    if (!r.re.test(path)) continue;
    if (!best || r.len > best.len || (r.len === best.len && r.allow && !best.allow)) best = r;
  }
  return best ? best.allow : true;
}

/** Policy from an HTTP outcome (status 0 = network error). */
export function policyFromResponse(status: number, body: string, token: string): RobotsPolicy {
  if (status >= 200 && status < 300) return parseRobots(body, token);
  if (status === 429 || status >= 500 || status === 0) return DISALLOW_ALL;
  return ALLOW_ALL; // 4xx: unavailable → no restrictions
}
