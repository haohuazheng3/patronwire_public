/**
 * Content-Security-Policy violation reports (the policy's report-uri, POST /api/errors/csp) turned into error-inbox
 * entries. The policy is enforced, so a violation means something was blocked for a real visitor: a third party that
 * moved hosts, a new embed nobody added to the policy, or a signed-in screen (dashboard, account, checkout handoff)
 * that the Report-Only rehearsal could not reach. Each one lands in the inbox as a client error and a new group emails
 * the owner, like any other browser error.
 *
 * Two body shapes arrive: the classic report-uri one ({"csp-report": {...}}, application/csp-report) and the Reporting
 * API one ([{type: "csp-violation", body: {...}}], application/reports+json). Both are reduced to the directive and
 * the blocked origin (never the full URL: query strings can carry anything, and one group per origin keeps the inbox
 * readable). Noise that is not ours is dropped: browser extensions injecting scripts or styles, eval/inline probes
 * from injected code, and reports about documents on other hosts (anyone can post here).
 */

export const CSP_REPORT_MAX_BODY = 8_000;

export interface CspViolation {
  directive: string;
  blocked: string;
  documentUrl: string;
  sourceFile: string | null;
  disposition: string | null;
}

const EXTENSION = /^(?:chrome|moz|safari(?:-web)?|ms-browser|edge)-extension:/i;
/** Blocked "URIs" that only injected code produces on a page that has no eval and no inline handlers of its own. */
const PSEUDO_NOISE = new Set(["about", "about:blank", "android-webview-video-poster"]);

function str(v: unknown, max = 500): string | null {
  return typeof v === "string" && v.length > 0 ? v.slice(0, max) : null;
}

/** "https://cdn.example.com/x.js?y" → "https://cdn.example.com"; keywords (inline, eval, data, blob) stay as they are. */
export function blockedOrigin(blocked: string): string {
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(blocked)) return blocked.replace(/:$/, "").slice(0, 60);
  try {
    return new URL(blocked).origin;
  } catch {
    return blocked.slice(0, 60);
  }
}

function fromRecord(r: Record<string, unknown>): CspViolation | null {
  const directive = str(r["effective-directive"]) ?? str(r.effectiveDirective) ?? str(r["violated-directive"]) ?? str(r.violatedDirective);
  const documentUrl = str(r["document-uri"]) ?? str(r.documentURL) ?? str(r.documentUri);
  if (!directive || !documentUrl) return null;
  const blocked = str(r["blocked-uri"]) ?? str(r.blockedURL) ?? str(r.blockedUri) ?? "inline";
  return {
    directive: directive.split(" ")[0],
    blocked,
    documentUrl,
    sourceFile: str(r["source-file"]) ?? str(r.sourceFile),
    disposition: str(r.disposition),
  };
}

/** The violations in one POST body (a classic report holds one, a Reporting API batch up to a few). */
export function parseCspReports(body: unknown): CspViolation[] {
  const out: CspViolation[] = [];
  if (Array.isArray(body)) {
    for (const item of body.slice(0, 10)) {
      if (item && typeof item === "object" && (item as { type?: unknown }).type === "csp-violation") {
        const b = (item as { body?: unknown }).body;
        const v = b && typeof b === "object" ? fromRecord(b as Record<string, unknown>) : null;
        if (v) out.push(v);
      }
    }
  } else if (body && typeof body === "object") {
    const r = (body as Record<string, unknown>)["csp-report"];
    const v = r && typeof r === "object" ? fromRecord(r as Record<string, unknown>) : null;
    if (v) out.push(v);
  }
  return out;
}

/** False for reports that are not about our pages or come from code we did not ship. */
export function isOurViolation(v: CspViolation, siteHost: string): boolean {
  let host: string;
  try {
    host = new URL(v.documentUrl).hostname;
  } catch {
    return false;
  }
  if (host !== siteHost && host !== `www.${siteHost}`) return false;
  if (EXTENSION.test(v.blocked) || (v.sourceFile && EXTENSION.test(v.sourceFile))) return false;
  if (PSEUDO_NOISE.has(v.blocked)) return false;
  return true;
}

/** The error-inbox message: one group per directive and blocked origin. */
export function cspMessage(v: CspViolation): string {
  return `CSP blocked ${v.directive}: ${blockedOrigin(v.blocked)}`;
}
