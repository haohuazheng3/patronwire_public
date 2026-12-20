/**
 * CSV export of brand lists (Pro: 10 a month, Studio: 50; lib/plans.ts exportsPerMonth): the columns, the rows and
 * the encoding. No database and no network here (unit-tested in tests/alerts/exportCsv.test.ts).
 *
 * What may be in a file:
 *  - Only the columns named in EXPORT_COLUMNS, each filled from one named field of a public brand card (the read
 *    model's BrandCard), the public program list, or the member's own follow (the brand's name and website). A new
 *    field on a snapshot never reaches a file by itself.
 *  - Nothing about a creator, and nothing that came through the YouTube Data API. Public snapshots hold no
 *    YouTube-sourced rows unless YT_DERIVED_PUBLIC is on; when it is, a brand's counts, dates and momentum may be
 *    built on such rows, so those cells are left empty and "YouTube" is dropped from its platforms
 *    (`youtubeInSnapshots`). The plan promises exports never carry YouTube API data.
 *
 * Cells are text someone else wrote (brand names come from public pages) and the file opens in a spreadsheet: a
 * cell that would be read as a formula is prefixed with an apostrophe.
 */
import { CATEGORY_BY_SLUG, PLATFORM_NAME } from "@/lib/intel/taxonomy";
import type { BrandCard, ProgramCard } from "@/lib/readmodel/types";

/** Byte order mark: without it Excel reads a UTF-8 file as the system's legacy code page. */
export const CSV_BOM = "\uFEFF";

/** A leading character that makes Excel, Numbers or Sheets evaluate the cell: = + - @, and tab / CR (which they skip). */
const FORMULA_START = /^[=+\-@\t\r]/;

/** One cell: neutralised if it could run as a formula, quoted if it holds a comma, a quote or a line break. */
export function csvCell(value: string | number | null | undefined): string {
  if (value == null) return "";
  // A number we produced ourselves is written as it is: "-5" from a counter is a number, not somebody's formula.
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  let s = value;
  if (FORMULA_START.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function csvLine(cells: (string | number | null | undefined)[]): string {
  return cells.map(csvCell).join(",");
}

/** What one row is built from. `card` is null for a followed brand that has no public card (yet). */
export interface ExportBrand {
  slug: string;
  name: string;
  domain: string;
  card: BrandCard | null;
  /** The brand's first open program in the public program list. */
  programUrl: string | null;
}

interface Ctx { site: string; youtubeInSnapshots: boolean }
interface Column { header: string; cell(b: ExportBrand, ctx: Ctx): string | number | null }

const day = (iso: string | null | undefined) => (iso && /^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10) : null);
/** A cell built on sponsorship rows: empty when those rows may include YouTube-sourced ones (see the header). */
const derived = <T,>(pick: (c: BrandCard) => T) => (b: ExportBrand, ctx: Ctx): T | null => (b.card && !ctx.youtubeInSnapshots ? pick(b.card) : null);
const MOMENTUM: Record<BrandCard["momentum"], string> = { active: "Active", cooling: "Cooling", dormant: "Dormant", new: "New" };

/** The whole file, column by column. Adding a column means adding a line here. */
export const EXPORT_COLUMNS: readonly Column[] = [
  { header: "Brand", cell: (b) => b.card?.name ?? b.name },
  { header: "Website", cell: (b) => b.card?.domain ?? b.domain },
  { header: "Niches", cell: (b) => (b.card ? b.card.categories.map((c) => CATEGORY_BY_SLUG[c]?.name ?? c).join("; ") : null) },
  { header: "Platforms", cell: (b) => (b.card ? b.card.platforms.filter((p) => p !== "youtube").map((p) => PLATFORM_NAME[p] ?? p).join("; ") : null) },
  { header: "Disclosed sponsorships (30 days)", cell: derived((c) => c.sponsorships30d) },
  { header: "Disclosed sponsorships (90 days)", cell: derived((c) => c.sponsorships90d) },
  { header: "Disclosed sponsorships (all time)", cell: derived((c) => c.sponsorshipsAll) },
  { header: "Creators sponsored (90 days)", cell: derived((c) => c.creators90d) },
  { header: "First seen", cell: derived((c) => day(c.firstSeenAt)) },
  { header: "Last sponsorship seen", cell: derived((c) => day(c.lastSeenAt)) },
  { header: "Momentum", cell: derived((c) => MOMENTUM[c.momentum] ?? null) },
  { header: "Open creator program", cell: (b) => (b.card ? (b.card.hasOpenProgram ? "Yes" : "No") : null) },
  { header: "Program page", cell: (b) => b.programUrl },
  { header: "PatronWire page", cell: (b, ctx) => (b.card ? `${ctx.site}/brands/${b.card.slug}` : null) },
];

/** The file's text: BOM, header line, one line per brand, CRLF line ends (RFC 4180). */
export function brandsCsv(brands: ExportBrand[], ctx: Ctx): string {
  const lines = [csvLine(EXPORT_COLUMNS.map((c) => c.header)), ...brands.map((b) => csvLine(EXPORT_COLUMNS.map((c) => c.cell(b, ctx))))];
  return CSV_BOM + lines.join("\r\n") + "\r\n";
}

/** Brand slug → the page of its first program that is open, from the public program list. Only http(s) links. */
export function programUrls(programs: Pick<ProgramCard, "brand" | "url" | "status">[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const p of programs) {
    if (p.status !== "open" || out.has(p.brand.slug) || !/^https?:\/\//i.test(p.url)) continue;
    out.set(p.brand.slug, p.url);
  }
  return out;
}

/** Rows for a list of public cards (a niche's directory). */
export function rowsFromCards(cards: BrandCard[], programs: Map<string, string>): ExportBrand[] {
  return cards.map((card) => ({ slug: card.slug, name: card.name, domain: card.domain, card, programUrl: programs.get(card.slug) ?? null }));
}

/** Rows for followed brands: each joined to its public card when it has one, in the order they were followed. */
export function rowsFromFollows(follows: { slug: string; name: string; domain: string }[], cards: BrandCard[], programs: Map<string, string>): ExportBrand[] {
  const bySlug = new Map(cards.map((c) => [c.slug, c]));
  return follows.map((f) => ({ slug: f.slug, name: f.name, domain: f.domain, card: bySlug.get(f.slug) ?? null, programUrl: bySlug.has(f.slug) ? programs.get(f.slug) ?? null : null }));
}

/* ------------------------------------------------------------------ what a request asks for */

export type ExportList = { list: "following" } | { list: "category"; category: string };

/** The list a query string names, or null. A category must be one of the taxonomy's. */
export function parseExportList(params: URLSearchParams): ExportList | null {
  const list = params.get("list");
  if (list === "following") return { list };
  const category = params.get("category") ?? "";
  if (list === "category" && Object.hasOwn(CATEGORY_BY_SLUG, category)) return { list, category };
  return null;
}

export function exportListKey(l: ExportList): string {
  return l.list === "following" ? "following" : `category:${l.category}`;
}

export function exportFilename(l: ExportList, now = new Date()): string {
  return `patronwire-${l.list === "following" ? "following" : l.category}-${now.toISOString().slice(0, 10)}.csv`;
}

/**
 * The marker that makes a repeated download free: the same list fetched again on the same UTC day (a double click,
 * a retry after the browser dropped the file) uses one export, not two. Same idea as a profile view counting once a
 * month (lib/public/live.ts meterProfileView).
 */
export function exportMarkerKey(userId: string, l: ExportList, now = new Date()): string {
  return `exp:${userId}:${exportListKey(l)}:${now.toISOString().slice(0, 10)}`;
}
