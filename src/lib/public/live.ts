/**
 * The only Neon queries of the public-site module, used by signed-in API routes (never by a page render):
 * the live feed and fresh brand rows for paid members, deep brand history (metered for Free), and the brand's
 * partnerships contact (Scout+). Rows are filtered exactly like the publisher filters snapshots: no hidden
 * brands/creators/sponsorships, only active rows, and nothing from a source whose kill switch is off.
 */
import { and, desc, eq, gte, inArray, lt, or, sql, type SQL } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { consumeUsage, getUsage } from "@/lib/entitlements";
import { CONFIDENCE, type AudienceBand, type Platform, type SponsorshipKind } from "@/lib/intel/taxonomy";
import { PUBLIC_DELAY_DAYS, type SponsorshipRow } from "@/lib/readmodel/types";
import { publicChange, type TermChange } from "./programTerms";

const DAY = 86_400_000;
export const LIVE_PAGE = 50;
export const HISTORY_PAGE = 50;

const s = schema.sponsorships;
const b = schema.brands;
const c = schema.creators;
const ci = schema.contentItems;
const src = schema.sources;

/** Common visibility rules (mirror of the publisher's): see module comment. */
function visible(minConfidence: number): SQL {
  return and(
    eq(s.hidden, false),
    eq(s.status, "active"),
    eq(b.hidden, false),
    eq(c.hidden, false),
    gte(s.confidence, minConfidence),
    sql`coalesce(${src.enabled}, true)`,
  ) as SQL;
}

async function selectRows(where: SQL, limit: number, offset = 0): Promise<SponsorshipRow[]> {
  const rows = await db()
    .select({
      id: s.id,
      kind: s.kind,
      confidence: s.confidence,
      signals: s.signals,
      evidence: s.evidence,
      evidenceUrl: s.evidenceUrl,
      promoCode: s.promoCode,
      observedAt: s.observedAt,
      detectedAt: s.detectedAt,
      brandSlug: b.slug,
      brandName: b.name,
      brandDomain: b.domain,
      creatorSlug: c.slug,
      creatorTitle: c.title,
      creatorPlatform: c.platform,
      creatorBand: c.audienceBand,
      creatorImage: c.imageUrl,
      contentTitle: ci.title,
      contentUrl: ci.url,
    })
    .from(s)
    .innerJoin(b, eq(b.id, s.brandId))
    .innerJoin(c, eq(c.id, s.creatorId))
    .innerJoin(ci, eq(ci.id, s.contentItemId))
    .leftJoin(src, eq(src.key, s.source))
    .where(where)
    .orderBy(desc(s.observedAt), desc(s.id))
    .limit(limit)
    .offset(offset);
  return rows.map((r) => ({
    id: r.id,
    brand: { slug: r.brandSlug, name: r.brandName, domain: r.brandDomain },
    creator: {
      slug: r.creatorSlug,
      title: r.creatorTitle,
      platform: r.creatorPlatform as Platform,
      audienceBand: (r.creatorBand ?? "unknown") as AudienceBand,
      imageUrl: r.creatorImage,
    },
    kind: r.kind as SponsorshipKind,
    confidence: r.confidence,
    signals: r.signals,
    evidence: r.evidence ? r.evidence.slice(0, 280) : null,
    evidenceUrl: r.evidenceUrl,
    contentTitle: r.contentTitle,
    contentUrl: r.contentUrl,
    promoCode: r.promoCode,
    observedAt: r.observedAt.toISOString(),
    detectedAt: r.detectedAt.toISOString(),
  }));
}

/* ------------------------------------------------------------------ cursor */

/** Opaque keyset cursor "<observedAt ISO>_<id>" in base64url. */
export function encodeCursor(row: Pick<SponsorshipRow, "observedAt" | "id">): string {
  return Buffer.from(`${row.observedAt}_${row.id}`).toString("base64url");
}

export function decodeCursor(cursor: string | null | undefined): { at: Date; id: number } | null {
  if (!cursor) return null;
  try {
    const raw = Buffer.from(cursor, "base64url").toString("utf8");
    const m = /^(\d{4}-\d{2}-\d{2}T[\d:.]+Z)_(\d{1,18})$/.exec(raw);
    if (!m) return null;
    const at = new Date(m[1]);
    const id = Number(m[2]);
    return Number.isNaN(at.getTime()) || !Number.isSafeInteger(id) ? null : { at, id };
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ queries */

/**
 * The live feed for paid members: newest observed first, including rows inside the public delay window and
 * rows between the feed and public confidence thresholds (the client labels those "inferred").
 * `historyDays` bounds how far back the cursor may page (plan limit; null = everything).
 */
export async function liveFeed(cursor: string | null, historyDays: number | null): Promise<{ items: SponsorshipRow[]; nextCursor: string | null }> {
  const cur = decodeCursor(cursor);
  const conds: SQL[] = [visible(CONFIDENCE.feed)];
  if (historyDays != null) conds.push(gte(s.observedAt, new Date(Date.now() - historyDays * DAY)));
  if (cur) conds.push(or(lt(s.observedAt, cur.at), and(eq(s.observedAt, cur.at), lt(s.id, cur.id))) as SQL);
  const items = await selectRows(and(...conds) as SQL, LIVE_PAGE + 1);
  const more = items.length > LIVE_PAGE;
  const page = items.slice(0, LIVE_PAGE);
  return { items: page, nextCursor: more && page.length ? encodeCursor(page[page.length - 1]) : null };
}

export async function brandBySlug(slug: string): Promise<{ id: number; slug: string; partnerUrl: string | null; contactEmail: string | null } | null> {
  const [row] = await db()
    .select({ id: b.id, slug: b.slug, partnerUrl: b.partnerUrl, contactEmail: b.contactEmail })
    .from(b)
    .where(and(eq(b.slug, slug), eq(b.hidden, false)))
    .limit(1);
  return row ?? null;
}

/** Rows inside the public delay window for one brand (what the snapshot withholds). */
export async function freshBrandRows(brandId: number): Promise<SponsorshipRow[]> {
  const since = new Date(Date.now() - PUBLIC_DELAY_DAYS * DAY);
  return selectRows(and(visible(CONFIDENCE.feed), eq(s.brandId, brandId), gte(s.observedAt, since)) as SQL, LIVE_PAGE);
}

/**
 * Deep history for one brand: public-window rows (older than the delay; fresh rows come from freshBrandRows)
 * within the plan's history depth, at the public confidence threshold, paged by offset.
 */
export async function brandHistory(brandId: number, offset: number, historyDays: number | null): Promise<{ rows: SponsorshipRow[]; more: boolean }> {
  const before = new Date(Date.now() - PUBLIC_DELAY_DAYS * DAY);
  const conds: SQL[] = [visible(CONFIDENCE.public), eq(s.brandId, brandId), lt(s.observedAt, before)];
  if (historyDays != null) conds.push(gte(s.observedAt, new Date(Date.now() - historyDays * DAY)));
  const rows = await selectRows(and(...conds) as SQL, HISTORY_PAGE + 1, offset);
  return { rows: rows.slice(0, HISTORY_PAGE), more: rows.length > HISTORY_PAGE };
}

/* ------------------------------------------------------------------ metering */

/** "2026-12" (UTC) and the first instant of the next month. */
export function monthWindow(now = new Date()): { month: string; resetAt: Date } {
  const month = now.toISOString().slice(0, 7);
  const resetAt = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  return { month, resetAt };
}

export function profileViewKey(userId: string, brandId: number, month: string): string {
  return `pv:${userId}:${brandId}:${month}`;
}

export type ViewOutcome = { ok: true; remaining: number } | { ok: false; used: number };

/**
 * Free plan: 10 distinct brand profiles a month. The first full view of a brand in a month inserts a marker row
 * (rate_limits, key pv:<user>:<brand>:<yyyy-mm>, reset at the next month) and only then consumes one view;
 * later views of the same brand that month are free. If the quota is spent the marker is removed again, so the
 * brand counts once it can actually be viewed (after an upgrade or next month).
 */
export async function meterProfileView(userId: string, brandId: number, limit: number): Promise<ViewOutcome> {
  const { month, resetAt } = monthWindow();
  const key = profileViewKey(userId, brandId, month);
  const inserted = await db()
    .insert(schema.rateLimits)
    .values({ key, count: 1, resetAt })
    .onConflictDoNothing({ target: schema.rateLimits.key })
    .returning({ key: schema.rateLimits.key });
  if (inserted.length > 0) {
    const allowed = await consumeUsage(userId, "views", limit);
    if (!allowed) {
      await db().delete(schema.rateLimits).where(eq(schema.rateLimits.key, key));
      return { ok: false, used: await getUsage(userId, "views") };
    }
  }
  const used = await getUsage(userId, "views");
  return { ok: true, remaining: Math.max(0, limit - used) };
}

/* ------------------------------------------------------------------ program change history (Pro) */

export const CHANGES_PAGE = 50;

/** Term changes of a public program, newest first; null when the program is not public. */
export async function programChangeLog(slug: string): Promise<TermChange[] | null> {
  const p = schema.creatorPrograms;
  const [prog] = await db()
    .select({ id: p.id })
    .from(p)
    .innerJoin(b, eq(b.id, p.brandId))
    .where(and(eq(p.slug, slug), eq(p.hidden, false), eq(b.hidden, false), inArray(p.reviewState, ["auto", "verified"])))
    .limit(1);
  if (!prog) return null;
  const pc = schema.programChanges;
  const rows = await db()
    .select({ changedAt: pc.changedAt, fields: pc.fields, before: pc.before, after: pc.after })
    .from(pc)
    .where(eq(pc.programId, prog.id))
    .orderBy(desc(pc.changedAt))
    .limit(CHANGES_PAGE);
  return rows
    .map((r) => publicChange({ changedAt: new Date(r.changedAt).toISOString(), fields: r.fields ?? [], before: r.before ?? null, after: r.after ?? {} }))
    .filter((x): x is TermChange => x !== null);
}
