/**
 * Display helpers for public pages. Pure and deterministic: dates are formatted in UTC with fixed English month
 * names, so the server HTML and a client re-render never disagree (no hydration mismatch, no locale drift).
 * Public pages are cached for up to an hour, so prefer absolute dates ("Dec 12, 2026") over "3 days ago".
 */
import type { ProgramCard } from "@/lib/readmodel/types";
import {
  AUDIENCE_BANDS,
  PAY_MODEL_NAME,
  PLATFORM_NAME,
  PROGRAM_KIND_NAME,
  SPONSORSHIP_KIND_NAME,
  CATEGORY_BY_SLUG,
  type AudienceBand,
} from "@/lib/intel/taxonomy";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export function fmtInt(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "0";
  return Math.round(n).toLocaleString("en-US");
}

/** 1,234 → "1.2k", 2,500,000 → "2.5M". Below 10,000 the full number is clearer. */
export function fmtCompact(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "0";
  const a = Math.abs(n);
  if (a < 10_000) return fmtInt(n);
  if (a < 1_000_000) return `${trimZero((n / 1000).toFixed(a < 100_000 ? 1 : 0))}k`;
  return `${trimZero((n / 1_000_000).toFixed(1))}M`;
}

function trimZero(s: string): string {
  return s.replace(/\.0$/, "");
}

export function fmtUsd(n: number | null | undefined, opts: { cents?: boolean } = {}): string {
  if (n == null || !Number.isFinite(n)) return "";
  const cents = opts.cents ?? !Number.isInteger(n);
  return `$${n.toLocaleString("en-US", { minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: cents ? 2 : 0 })}`;
}

function toDate(iso: string | Date | null | undefined): Date | null {
  if (!iso) return null;
  const d = iso instanceof Date ? iso : new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** "Dec 12, 2026" (UTC). Empty string for a missing or invalid date. */
export function fmtDate(iso: string | Date | null | undefined): string {
  const d = toDate(iso);
  if (!d) return "";
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
}

/** "Dec 12" (UTC), for dense lists inside one year. */
export function fmtDay(iso: string | Date | null | undefined): string {
  const d = toDate(iso);
  if (!d) return "";
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

/** "Dec 12, 2026, 14:05 UTC". */
export function fmtDateTime(iso: string | Date | null | undefined): string {
  const d = toDate(iso);
  if (!d) return "";
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${fmtDate(d)}, ${hh}:${mm} UTC`;
}

/** "2026-11" → "Nov" (or "Nov 2026" with year). */
export function fmtMonth(key: string, withYear = false): string {
  const m = /^(\d{4})-(\d{2})$/.exec(key);
  if (!m) return key;
  const idx = Number(m[2]) - 1;
  if (idx < 0 || idx > 11) return key;
  return withYear ? `${MONTHS[idx]} ${m[1]}` : MONTHS[idx];
}

export function fmtMonthLong(key: string): string {
  const m = /^(\d{4})-(\d{2})$/.exec(key);
  if (!m) return key;
  const idx = Number(m[2]) - 1;
  return idx >= 0 && idx < 12 ? `${MONTHS_LONG[idx]} ${m[1]}` : key;
}

/** ISO date "YYYY-MM-DD" (UTC). */
export function isoDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function platformName(p: string): string {
  return PLATFORM_NAME[p] ?? p;
}

/** Singular label for a row ("Podcast", "Newsletter"). */
export function platformLabel(p: string): string {
  const map: Record<string, string> = {
    podcast: "Podcast",
    newsletter: "Newsletter",
    youtube: "YouTube",
    tiktok: "TikTok",
    instagram: "Instagram",
    twitch: "Twitch",
    blog: "Blog",
  };
  return map[p] ?? p;
}

export function bandName(b: AudienceBand | string | null | undefined): string {
  if (!b || b === "unknown") return "Audience unknown";
  return AUDIENCE_BANDS.find((x) => x.id === b)?.name ?? String(b);
}

export function kindName(k: string): string {
  return (SPONSORSHIP_KIND_NAME as Record<string, string>)[k] ?? k;
}

export function categoryName(slug: string): string {
  return CATEGORY_BY_SLUG[slug]?.name ?? slug;
}

export function payModelName(m: string): string {
  return PAY_MODEL_NAME[m] ?? PAY_MODEL_NAME.unknown;
}

export function programKindName(k: string): string {
  return PROGRAM_KIND_NAME[k] ?? k;
}

export const MOMENTUM_LABEL: Record<string, { label: string; describe: string }> = {
  active: { label: "Active", describe: "Sponsored a creator in the last 30 days" },
  cooling: { label: "Cooling", describe: "Last sponsorship 30–90 days ago" },
  dormant: { label: "Dormant", describe: "No sponsorship in 90+ days" },
  new: { label: "New sponsor", describe: "First seen sponsoring in the last 30 days" },
};

export const PROGRAM_STATUS_LABEL: Record<string, string> = {
  open: "Open",
  closed: "Closed",
  waitlist: "Waitlist",
  invite_only: "Invite only",
  unknown: "Status unknown",
};

/**
 * The one-line pay summary shown first on every program card: cash vs credits at a glance.
 * Uses only the terms the program states; never estimates.
 */
export function payHeadline(p: Pick<ProgramCard, "payModel" | "payMin" | "payMax" | "commissionPct" | "commissionMonths" | "cpmUsd" | "cpaUsd" | "capPerPostUsd">): string {
  switch (p.payModel) {
    case "cpm":
      if (p.cpmUsd != null) return `${fmtUsd(p.cpmUsd)} per 1,000 views${p.capPerPostUsd != null ? `, up to ${fmtUsd(p.capPerPostUsd)} a post` : ""}`;
      return "Pay per view";
    case "rev_share":
      if (p.commissionPct != null) {
        const months = p.commissionMonths != null ? ` for ${p.commissionMonths} month${p.commissionMonths === 1 ? "" : "s"}` : "";
        return `${trimZero(String(Math.round(p.commissionPct * 10) / 10))}% commission${months}`;
      }
      return "Revenue share";
    case "cpa":
      return p.cpaUsd != null ? `${fmtUsd(p.cpaUsd)} per sale` : "Per sale";
    case "cpl":
      return p.cpaUsd != null ? `${fmtUsd(p.cpaUsd)} per lead` : "Per lead";
    case "flat_fee":
    case "hybrid": {
      const base = p.payModel === "hybrid" ? "Hybrid" : "Flat fee";
      if (p.payMin != null && p.payMax != null && p.payMax !== p.payMin) return `${fmtUsd(p.payMin)}–${fmtUsd(p.payMax)} per post`;
      if (p.payMin != null) return `From ${fmtUsd(p.payMin)} per post`;
      if (p.payMax != null) return `Up to ${fmtUsd(p.payMax)} per post`;
      return base;
    }
    case "product_only":
      return "Product / credits only";
    default:
      return "Terms not stated";
  }
}

/** True when the program pays money (not only product or credits). */
export function paysCash(p: Pick<ProgramCard, "payModel">): boolean {
  return p.payModel !== "product_only" && p.payModel !== "unknown";
}

export function truncate(s: string | null | undefined, max: number): string {
  if (!s) return "";
  if (s.length <= max) return s;
  return `${s.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

/** "1 brand" / "3 brands". */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${fmtInt(n)} ${n === 1 ? one : many}`;
}

/** Hostname without "www." for display, or the input when it is not a URL. */
export function hostOf(url: string | null | undefined): string {
  if (!url) return "";
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** Only http(s) URLs are ever rendered as links (snapshot data comes from public pages we do not control). */
export function safeHref(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
}

/** Deterministic hue (0–359) for a string: brand tints, monogram backgrounds, OG images. */
export function hueOf(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h) % 360;
}

/** Up to two letters for a monogram: "Example Brand" → "EB", "notion.so" → "N". */
export function initials(name: string): string {
  const words = name.replace(/[^\p{L}\p{N}\s]/gu, " ").trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  if (words.length === 1) return words[0].slice(0, 1).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}
