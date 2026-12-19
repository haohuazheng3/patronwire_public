/**
 * Local-time math for quiet hours and digests, in the user's IANA zone, with Intl only (no tz database of our own).
 * Pure: unit-tested in tests/alerts/time.test.ts.
 */

export const DEFAULT_TIMEZONE = "America/New_York";

/** A zone Intl understands. Anything else is replaced by the default before it is stored or used. */
export function isValidTimeZone(tz: unknown): tz is string {
  if (typeof tz !== "string" || !tz || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function safeZone(tz: string | null | undefined): string {
  return isValidTimeZone(tz) ? tz : DEFAULT_TIMEZONE;
}

export interface LocalParts {
  year: number;
  month: number; // 1–12
  day: number;
  hour: number; // 0–23
  minute: number;
  /** ISO weekday: 1 = Monday … 7 = Sunday. */
  weekday: number;
}

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function fmt(tz: string): Intl.DateTimeFormat {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short" });
    fmtCache.set(tz, f);
  }
  return f;
}

const WEEKDAY: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };

export function localParts(at: Date, tz: string): LocalParts {
  const parts = fmt(safeZone(tz)).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const hour = Number(get("hour")) % 24; // some engines print 24 for midnight
  return { year: Number(get("year")), month: Number(get("month")), day: Number(get("day")), hour, minute: Number(get("minute")), weekday: WEEKDAY[get("weekday")] ?? 1 };
}

/** The zone's offset from UTC at that instant, in ms (local wall clock − UTC). */
function offsetMs(at: Date, tz: string): number {
  const p = localParts(at, tz);
  const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  return wall - Math.floor(at.getTime() / 60_000) * 60_000;
}

/** The UTC instant at which the zone's wall clock reads y-m-d h:mi (a time skipped by a DST jump moves forward). */
export function zonedTimeToUtc(y: number, m: number, d: number, h: number, mi: number, tz: string): Date {
  const wall = Date.UTC(y, m - 1, d, h, mi);
  let guess = wall - offsetMs(new Date(wall), tz);
  // Two passes settle the offset on either side of a DST change.
  guess = wall - offsetMs(new Date(guess), tz);
  // A wall time the zone skips (spring forward) has no instant, and in zones west of UTC the passes land an hour
  // early, still before the jump. Take the later of the readings with the offsets from either side: the moment after
  // the jump (02:30 in New York on a spring-forward night → 03:30 EDT).
  if (guess + offsetMs(new Date(guess), tz) !== wall) {
    const before = wall - offsetMs(new Date(guess - 3 * 3600_000), tz);
    const after = wall - offsetMs(new Date(guess + 3 * 3600_000), tz);
    guess = Math.max(guess, before, after);
  }
  return new Date(guess);
}

/** Is this local hour inside quiet hours [start, end)? start == end = no quiet hours; start > end wraps midnight. */
export function inQuietHours(hour: number, start: number, end: number): boolean {
  if (start === end) return false;
  return start < end ? hour >= start && hour < end : hour >= start || hour < end;
}

/**
 * When an instant alert may go out: now, or — inside quiet hours — the next moment the user's clock reads quietEnd:00.
 */
export function quietDueAt(now: Date, tz: string, start: number, end: number): Date {
  const zone = safeZone(tz);
  const p = localParts(now, zone);
  if (!inQuietHours(p.hour, start, end)) return now;
  let at = zonedTimeToUtc(p.year, p.month, p.day, end, 0, zone);
  if (at.getTime() <= now.getTime()) {
    const next = new Date(Date.UTC(p.year, p.month - 1, p.day) + 86_400_000);
    at = zonedTimeToUtc(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), end, 0, zone);
  }
  return at;
}

/** "2026-12-19": the user's local date. */
export function localDateKey(now: Date, tz: string): string {
  const p = localParts(now, tz);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

/** ISO-8601 week of a calendar date: "2026-W51". */
export function isoWeekKey(year: number, month: number, day: number): string {
  const d = new Date(Date.UTC(year, month - 1, day));
  const wd = d.getUTCDay() || 7; // Mon=1 … Sun=7
  d.setUTCDate(d.getUTCDate() + 4 - wd); // the Thursday of this week decides the year
  const yearStart = Date.UTC(d.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((d.getTime() - yearStart) / 86_400_000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

export type DigestCadence = "daily" | "weekly";

/** The digests row key: the local date for daily, the local ISO week for weekly. */
export function periodKey(cadence: DigestCadence, now: Date, tz: string): string {
  const p = localParts(now, tz);
  return cadence === "daily" ? localDateKey(now, tz) : isoWeekKey(p.year, p.month, p.day);
}

/**
 * Is a digest of this cadence due for the user now? The hourly cycle runs at minute 7: the digest goes in the user's
 * chosen local hour, or the hour after it (a missed or late cycle catches up; the digests row stops a second send).
 * Never across local midnight, so the period key stays the same day. Weekly digests go out on Mondays.
 */
export function digestDue(cadence: DigestCadence, now: Date, tz: string, digestHour: number): boolean {
  const p = localParts(now, tz);
  if (cadence === "weekly" && p.weekday !== 1) return false;
  return p.hour === digestHour || (digestHour < 23 && p.hour === digestHour + 1);
}

/** Calendar month key for the free plan's one instant alert ("2026-12", UTC like lib/entitlements usageKey). */
export function monthKey(now: Date): string {
  return now.toISOString().slice(0, 7);
}
