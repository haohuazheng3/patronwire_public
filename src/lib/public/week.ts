/**
 * ISO-8601 weeks as used in /new-sponsors/<week> URLs: "2026-w51" (lower-case w, two-digit week).
 * Weeks start on Monday (UTC); week 1 is the week with the year's first Thursday.
 */

export const WEEK_RE = /^(\d{4})-w(\d{2})$/;

export interface IsoWeek {
  year: number;
  week: number;
}

export function parseWeek(key: string): IsoWeek | null {
  const m = WEEK_RE.exec(key);
  if (!m) return null;
  const year = Number(m[1]);
  const week = Number(m[2]);
  if (week < 1 || week > weeksInYear(year)) return null;
  return { year, week };
}

export function weekKey(w: IsoWeek): string {
  return `${w.year}-w${String(w.week).padStart(2, "0")}`;
}

/** The ISO week a UTC instant falls in. */
export function isoWeekOf(d: Date): IsoWeek {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = t.getUTCDay() || 7; // Mon=1 … Sun=7
  t.setUTCDate(t.getUTCDate() + 4 - day); // the Thursday of this week decides the year
  const year = t.getUTCFullYear();
  const jan1 = Date.UTC(year, 0, 1);
  const week = Math.ceil(((t.getTime() - jan1) / 86_400_000 + 1) / 7);
  return { year, week };
}

/** Monday 00:00 UTC of an ISO week. */
export function weekStart(w: IsoWeek): Date {
  const jan4 = new Date(Date.UTC(w.year, 0, 4));
  const day = jan4.getUTCDay() || 7;
  const mondayW1 = Date.UTC(w.year, 0, 4 - (day - 1));
  return new Date(mondayW1 + (w.week - 1) * 7 * 86_400_000);
}

export function weeksInYear(year: number): number {
  // A year has 53 ISO weeks when Dec 28 falls in week 53.
  const dec28 = new Date(Date.UTC(year, 11, 28));
  return isoWeekOfNoCheck(dec28);
}

function isoWeekOfNoCheck(d: Date): number {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const jan1 = Date.UTC(t.getUTCFullYear(), 0, 1);
  return Math.ceil(((t.getTime() - jan1) / 86_400_000 + 1) / 7);
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Dec 14 – Dec 20, 2026" (Monday to Sunday). */
export function weekRangeLabel(key: string): string {
  const w = parseWeek(key);
  if (!w) return key;
  const a = weekStart(w);
  const b = new Date(a.getTime() + 6 * 86_400_000);
  const left = `${MONTHS[a.getUTCMonth()]} ${a.getUTCDate()}${a.getUTCFullYear() !== b.getUTCFullYear() ? `, ${a.getUTCFullYear()}` : ""}`;
  return `${left} – ${MONTHS[b.getUTCMonth()]} ${b.getUTCDate()}, ${b.getUTCFullYear()}`;
}

/** "Week 51, 2026". */
export function weekTitle(key: string): string {
  const w = parseWeek(key);
  return w ? `Week ${w.week}, ${w.year}` : key;
}

/** Newest first, invalid keys dropped, duplicates removed. */
export function sortWeeksDesc(keys: string[]): string[] {
  const valid = [...new Set(keys)].filter((k) => parseWeek(k) !== null);
  return valid.sort((x, y) => (x < y ? 1 : x > y ? -1 : 0));
}

/** The previous and next week keys (for archive navigation), limited to `known` when given. */
export function adjacentWeeks(key: string, known: string[]): { prev: string | null; next: string | null } {
  const sorted = sortWeeksDesc(known);
  const i = sorted.indexOf(key);
  if (i === -1) return { prev: null, next: null };
  return { prev: sorted[i + 1] ?? null, next: i > 0 ? sorted[i - 1] : null };
}
