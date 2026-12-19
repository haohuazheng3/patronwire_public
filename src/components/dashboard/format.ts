/** Display helpers for the dashboard (English, the reader's own clock and zone). */
import { AUDIENCE_BANDS, PAY_MODEL_NAME, PLATFORM_NAME } from "@/lib/intel/taxonomy";

export function relTime(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "";
  const s = Math.round((now - Date.parse(iso)) / 1000);
  if (s < 0) {
    const f = -s;
    if (f < 3600) return `in ${Math.max(1, Math.round(f / 60))} min`;
    if (f < 86_400) return `in ${Math.round(f / 3600)} h`;
    return `in ${Math.round(f / 86_400)} days`;
  }
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86_400) return `${Math.round(s / 3600)} h ago`;
  if (s < 7 * 86_400) return `${Math.round(s / 86_400)} d ago`;
  return shortDate(iso);
}

export function shortDate(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(d.getFullYear() !== new Date().getFullYear() ? { year: "numeric" } : {}) });
}

export function money(cents: number | null | undefined, currency = "USD"): string {
  if (cents == null) return "";
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: cents % 100 === 0 ? 0 : 2 }).format(cents / 100);
  } catch {
    return `${(cents / 100).toFixed(2)} ${currency}`;
  }
}

export function usd(n: number | null | undefined): string {
  return n == null ? "" : `$${n.toLocaleString("en-US")}`;
}

export const bandName = (b: string | null | undefined) => AUDIENCE_BANDS.find((x) => x.id === b)?.name ?? null;
export const platformName = (p: string | null | undefined) => (p ? PLATFORM_NAME[p] ?? p : null);
export const payModelName = (p: string | null | undefined) => (p ? PAY_MODEL_NAME[p] ?? null : null);

export function hourLabel(h: number): string {
  const d = new Date(2000, 0, 1, h);
  return d.toLocaleTimeString("en-US", { hour: "numeric" });
}

/** Days left until iso, rounded up (a trial ending in 30 h has "2 days" left). */
export function daysLeft(iso: string | null | undefined, now = Date.now()): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso) - now;
  return ms <= 0 ? 0 : Math.ceil(ms / 86_400_000);
}

export const limitText = (used: number, limit: number | null) => (limit == null ? `${used}` : `${used}/${limit}`);
