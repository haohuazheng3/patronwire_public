/**
 * The terms table of a program page: one row per stated term, each with the page it came from and the date we
 * checked it (fieldSources), conflicts flagged. Only terms the program states are listed — no estimates.
 */
import type { ProgramCard } from "@/lib/readmodel/types";
import { categoryName, fmtInt, fmtUsd, payModelName, platformLabel, programKindName, PROGRAM_STATUS_LABEL } from "./format";

export interface TermRow {
  field: string;
  label: string;
  value: string;
  source: { url: string; at: string; conflict: boolean } | null;
}

/**
 * Whether a program page may be indexed: a closed program stays indexable only once a person verified it (an
 * unverified closed listing is thin and possibly stale). The page's robots tag and the sitemap both use this.
 */
export function programIndexable(p: { status: ProgramCard["status"] | string; reviewState: ProgramCard["reviewState"] | string }): boolean {
  return p.status !== "closed" || p.reviewState === "verified";
}

/** fieldSources keys may be camelCase (as in ProgramCard) or snake_case (as in the database). */
function sourceFor(p: ProgramCard, ...fields: string[]): TermRow["source"] {
  const fs = p.fieldSources ?? {};
  for (const f of fields) {
    const snake = f.replace(/[A-Z]/g, (m) => `_${m.toLowerCase()}`);
    const s = fs[f] ?? fs[snake];
    if (s && typeof s.url === "string") return { url: s.url, at: s.at, conflict: Boolean(s.conflict) };
  }
  return null;
}

export function programTerms(p: ProgramCard): TermRow[] {
  const rows: TermRow[] = [];
  const add = (field: string, label: string, value: string | null, ...alt: string[]) => {
    if (value) rows.push({ field, label, value, source: sourceFor(p, field, ...alt) });
  };
  add("payModel", "Pay model", payModelName(p.payModel));
  if (p.payMin != null || p.payMax != null) {
    const v = p.payMin != null && p.payMax != null && p.payMax !== p.payMin ? `${fmtUsd(p.payMin)}–${fmtUsd(p.payMax)}` : fmtUsd(p.payMin ?? p.payMax);
    add("payMin", "Flat fee per deliverable", v, "payMax");
  }
  add("cpmUsd", "Rate per 1,000 views", p.cpmUsd != null ? fmtUsd(p.cpmUsd) : null);
  add("capPerPostUsd", "Cap per post", p.capPerPostUsd != null ? fmtUsd(p.capPerPostUsd) : null);
  add("commissionPct", "Commission", p.commissionPct != null ? `${Math.round(p.commissionPct * 10) / 10}%` : null);
  add("commissionMonths", "Commission duration", p.commissionMonths != null ? `${p.commissionMonths} month${p.commissionMonths === 1 ? "" : "s"}` : null);
  add("cpaUsd", p.payModel === "cpl" ? "Per lead" : "Per sale", p.cpaUsd != null ? fmtUsd(p.cpaUsd) : null);
  add("cookieDays", "Cookie window", p.cookieDays != null ? `${p.cookieDays} days` : null);
  add("budgetTotalUsd", "Campaign budget", p.budgetTotalUsd != null ? fmtUsd(p.budgetTotalUsd) : null);
  add("budgetRemainingUsd", "Budget remaining", p.budgetRemainingUsd != null ? fmtUsd(p.budgetRemainingUsd) : null);
  add("minAudience", "Minimum audience", p.minAudience != null ? fmtInt(p.minAudience) : null);
  add("platforms", "Platforms", p.platforms.length ? p.platforms.map(platformLabel).join(", ") : null);
  add("kind", "Program type", programKindName(p.kind));
  add("categories", "Categories", p.categories.length ? p.categories.map(categoryName).join(", ") : null);
  add("status", "Status", PROGRAM_STATUS_LABEL[p.status] ?? p.status);
  return rows;
}

/** True when any stated term has conflicting sources. */
export function hasConflict(p: ProgramCard): boolean {
  return Object.values(p.fieldSources ?? {}).some((s) => s && s.conflict);
}

/** Share of a pay-per-view campaign's budget still left (0–100), when both figures are stated. */
export function budgetLeftPct(p: Pick<ProgramCard, "budgetTotalUsd" | "budgetRemainingUsd">): number | null {
  if (p.budgetTotalUsd == null || p.budgetRemainingUsd == null || p.budgetTotalUsd <= 0) return null;
  return Math.max(0, Math.min(100, Math.round((p.budgetRemainingUsd / p.budgetTotalUsd) * 100)));
}

/** Program fields a change log may show (never contact addresses or internal bookkeeping). */
export const PUBLIC_TERM_FIELDS = [
  "title",
  "applyUrl",
  "kind",
  "payModel",
  "payMin",
  "payMax",
  "commissionPct",
  "commissionMonths",
  "cookieDays",
  "cpmUsd",
  "cpaUsd",
  "capPerPostUsd",
  "budgetTotalUsd",
  "budgetRemainingUsd",
  "minAudience",
  "platforms",
  "categories",
  "requirements",
  "status",
] as const;
export type PublicTermField = (typeof PUBLIC_TERM_FIELDS)[number];

const TERM_SET = new Set<string>(PUBLIC_TERM_FIELDS);

export function camelField(f: string): string {
  return f.replace(/_([a-z])/g, (_, ch: string) => ch.toUpperCase());
}

/** Keep only public term fields (snake_case or camelCase keys in, camelCase out). */
export function pickTerms(obj: Record<string, unknown> | null | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!obj || typeof obj !== "object") return out;
  for (const [k, v] of Object.entries(obj)) {
    const key = camelField(k);
    if (TERM_SET.has(key)) out[key] = v;
  }
  return out;
}

export interface TermChange {
  changedAt: string;
  fields: string[];
  before: Record<string, unknown>;
  after: Record<string, unknown>;
}

/** A change row reduced to its public fields; null when nothing public changed. */
export function publicChange(row: { changedAt: string; fields: string[]; before: Record<string, unknown> | null; after: Record<string, unknown> }): TermChange | null {
  const fields = [...new Set(row.fields.map(camelField).filter((f) => TERM_SET.has(f)))];
  const before = pickTerms(row.before);
  const after = pickTerms(row.after);
  const keys = fields.length > 0 ? fields : Object.keys(after).filter((k) => JSON.stringify(after[k]) !== JSON.stringify(before[k]));
  if (keys.length === 0) return null;
  const only = (o: Record<string, unknown>) => Object.fromEntries(keys.filter((k) => k in o).map((k) => [k, o[k]]));
  return { changedAt: row.changedAt, fields: keys, before: only(before), after: only(after) };
}

const FIELD_LABEL: Record<string, string> = {
  title: "Title",
  applyUrl: "Apply link",
  kind: "Program type",
  payModel: "Pay model",
  payMin: "Minimum fee",
  payMax: "Maximum fee",
  commissionPct: "Commission",
  commissionMonths: "Commission duration",
  cookieDays: "Cookie window",
  cpmUsd: "Rate per 1,000 views",
  cpaUsd: "Per sale / lead",
  capPerPostUsd: "Cap per post",
  budgetTotalUsd: "Campaign budget",
  budgetRemainingUsd: "Budget remaining",
  minAudience: "Minimum audience",
  platforms: "Platforms",
  categories: "Categories",
  requirements: "Requirements",
  status: "Status",
};

export function termLabel(field: string): string {
  return FIELD_LABEL[field] ?? field;
}

/** Plain-text value of a changed field for the change log. */
export function termValue(field: string, v: unknown): string {
  if (v === null || v === undefined || v === "") return "—";
  if (Array.isArray(v)) return v.length ? v.map(String).join(", ") : "—";
  if (typeof v === "number") {
    if (field === "commissionPct") return `${Math.round(v * 10) / 10}%`;
    if (field === "commissionMonths") return `${v} month${v === 1 ? "" : "s"}`;
    if (field === "cookieDays") return `${v} days`;
    if (field === "minAudience") return fmtInt(v);
    if (/Usd$|^pay(Min|Max)$/.test(field)) return fmtUsd(v);
    return String(v);
  }
  if (field === "payModel" && typeof v === "string") return payModelName(v);
  if (field === "status" && typeof v === "string") return PROGRAM_STATUS_LABEL[v] ?? v;
  if (field === "kind" && typeof v === "string") return programKindName(v);
  const s = String(v);
  return s.length > 200 ? `${s.slice(0, 199)}…` : s;
}
