/** Formatting for the admin console (pure; server-rendered, so "ago" is relative to the request time). */

export function timeAgo(d: Date | string | null | undefined, now = Date.now()): string {
  if (!d) return "—";
  const t = typeof d === "string" ? Date.parse(d) : d.getTime();
  if (!Number.isFinite(t)) return "—";
  const s = Math.round((now - t) / 1000);
  if (s < 0) {
    const f = -s;
    if (f < 3600) return `in ${Math.max(1, Math.round(f / 60))} min`;
    if (f < 86400 * 2) return `in ${Math.round(f / 3600)} h`;
    return `in ${Math.round(f / 86400)} d`;
  }
  if (s < 45) return `${s} s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400 * 2) return `${Math.round(s / 3600)} h ago`;
  if (s < 86400 * 60) return `${Math.round(s / 86400)} d ago`;
  return new Date(t).toISOString().slice(0, 10);
}

export function bytes(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

export function ms(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  if (n < 1000) return `${Math.round(n)} ms`;
  if (n < 120_000) return `${(n / 1000).toFixed(1)} s`;
  return `${Math.round(n / 60_000)} min`;
}

export function num(n: number | null | undefined): string {
  return n == null || !Number.isFinite(n) ? "—" : n.toLocaleString("en-US");
}

/** Compact JSON for a table cell. */
export function brief(v: unknown, max = 200): string {
  if (v == null) return "";
  let s: string;
  try {
    s = typeof v === "string" ? v : JSON.stringify(v);
  } catch {
    s = String(v);
  }
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** First value of a search param. */
export function param(sp: Record<string, string | string[] | undefined>, k: string): string {
  const v = sp[k];
  return typeof v === "string" ? v : Array.isArray(v) ? (v[0] ?? "") : "";
}

export function pageParam(sp: Record<string, string | string[] | undefined>): number {
  const n = Number(param(sp, "page"));
  return Number.isInteger(n) && n > 0 && n < 10_000 ? n : 0;
}

/**
 * The instant a server-rendered admin page is built: every "ago" on the page is measured from it. A function (not
 * Date.now() in the component) so render stays pure for the React compiler's lint; a server component renders once
 * per request, so this is that request's time.
 */
export function requestTime(): number {
  return Date.now();
}

/** Whether an ISO instant is still ahead (client components: comp / trial end dates). */
export function isFuture(iso: string | null | undefined): boolean {
  return iso ? Date.parse(iso) > Date.now() : false;
}
