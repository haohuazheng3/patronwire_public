/**
 * MATCH: new intel_events → matches (one row per user × event). Runs first in the hourly alert cycle.
 *
 * Which events: dispatched_at IS NULL and id above (cursor − LATE_COMMIT_WINDOW). The cursor (app_state
 * "alerts.cursor") keeps the scan short; dispatched_at is the truth, so an event whose transaction committed after a
 * higher id was already processed (the daily and hourly cycles both start at minute 7) is still picked up.
 * Skipped (but marked dispatched): backfill, confidence below CONFIDENCE.feed, hidden brands / creators / sponsorships,
 * sponsorships no longer active, sources switched off (sources.enabled = false), programs not yet reviewed.
 *
 * Who: active, unpaused rules (only the oldest N within the plan's rule limit) and follows (oldest N within the
 * brand / creator follow limits) of each user; kinds above the user's plan never match. Every write is idempotent:
 * matches are unique on (user, event) and inserted with ON CONFLICT DO NOTHING.
 *
 * Storage (Neon has 1 GB): at most MAX_NEW_PER_USER_PER_PASS new matches per member per pass (their most valuable;
 * the rest are only counted), and at most MAX_PENDING_PER_USER pending per member (the oldest beyond it are skipped).
 * Old settled matches are deleted once a day (prune.ts).
 */
import { and, asc, eq, gt, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db, schema } from "@/lib/db";
import { consumeUsage, getEntitlements, type Entitlements } from "@/lib/entitlements";
import { CONFIDENCE } from "@/lib/intel/taxonomy";
import { PLANS, type Cadence } from "@/lib/plans";
import { MAX_PENDING_PER_USER, capCandidates, matchForUser, pickFreeInstant, type FollowRef, type MatchCandidate, type RuleRef, type UserCtx } from "./policy";
import { effectiveIds, readFilters, type MatchEvent } from "./rules";
import { quietDueAt, safeZone } from "./time";
import { eventStillShown } from "./visibility";

export const CURSOR_KEY = "alerts.cursor";
const BATCH = 400;
/** How far below the cursor a late-committed event is still picked up. */
const LATE_COMMIT_WINDOW = 5_000;

const { intelEvents: e, brands: b, creators: c, sponsorships: s, creatorPrograms: p, alertRules: r, follows: f, matches: m, users: u, appState } = schema;
const sSrc = alias(schema.sources, "s_src");
const pSrc = alias(schema.sources, "p_src");

export interface MatchStats {
  events: number;
  eligible: number;
  matched: number;
  freeInstant: number;
  /** Candidates over a member's per-pass cap: counted, not written. */
  capped: number;
  /** Pending matches over a member's cap, skipped. */
  overflowSkipped: number;
  cursor: number;
}

/** What one matching pass keeps across its batches: new matches per member, and the members who got any. */
interface PassState { taken: Map<string, number>; touched: Set<string> }

export type EntitlementCache = Map<string, Entitlements>;

export async function entitlementsFor(cache: EntitlementCache, userId: string): Promise<Entitlements> {
  let ent = cache.get(userId);
  if (!ent) {
    ent = await getEntitlements(userId);
    cache.set(userId, ent);
  }
  return ent;
}

async function readCursor(): Promise<number> {
  const d = db();
  const [row] = await d.select({ value: appState.value }).from(appState).where(eq(appState.key, CURSOR_KEY)).limit(1);
  const v = row?.value as { id?: unknown } | undefined;
  if (v && typeof v.id === "number" && Number.isFinite(v.id)) return v.id;
  // First run: start a day back, so a late first deploy does not replay months of events into everyone's digest.
  const [first] = await d.select({ id: sql<string | null>`max(${e.id})` }).from(e).where(lt(e.detectedAt, new Date(Date.now() - 86_400_000)));
  return Number(first?.id ?? 0) || 0;
}

async function writeCursor(id: number): Promise<void> {
  await db()
    .insert(appState)
    .values({ key: CURSOR_KEY, value: { id }, updatedAt: new Date() })
    .onConflictDoUpdate({ target: appState.key, set: { value: { id }, updatedAt: new Date() } });
}

function loadBatch(floor: number) {
  return db()
    .select({
      id: e.id, kind: e.kind, brandId: e.brandId, parentBrandId: e.parentBrandId, creatorId: e.creatorId, programId: e.programId,
      sponsorshipId: e.sponsorshipId, platform: e.platform, categories: e.categories, audienceBand: e.audienceBand, payoutUsd: e.payoutUsd,
      confidence: e.confidence, occurredAt: e.occurredAt, backfill: e.backfill, title: e.title,
      brandName: b.name, brandHidden: b.hidden,
      creatorTitle: c.title, creatorHidden: c.hidden,
      late: s.late, sHidden: s.hidden, sStatus: s.status, evidence: s.evidence, sSourceOn: sSrc.enabled,
      pHidden: p.hidden, pReview: p.reviewState, pSourceOn: pSrc.enabled,
    })
    .from(e)
    .leftJoin(b, eq(b.id, e.brandId))
    .leftJoin(c, eq(c.id, e.creatorId))
    .leftJoin(s, eq(s.id, e.sponsorshipId))
    .leftJoin(sSrc, eq(sSrc.key, s.source))
    .leftJoin(p, eq(p.id, e.programId))
    .leftJoin(pSrc, eq(pSrc.key, p.source))
    .where(and(isNull(e.dispatchedAt), gt(e.id, floor)))
    .orderBy(asc(e.id))
    .limit(BATCH);
}

type BatchRow = Awaited<ReturnType<typeof loadBatch>>[number];

/** Pure: may this event alert anyone? */
export function eventEligible(row: BatchRow): boolean {
  if (row.backfill || row.confidence < CONFIDENCE.feed) return false;
  return eventStillShown(row);
}

function toMatchEvent(row: BatchRow): MatchEvent {
  return {
    id: row.id,
    kind: row.kind,
    brandId: row.brandId,
    parentBrandId: row.parentBrandId,
    creatorId: row.creatorId,
    programId: row.programId,
    sponsorshipId: row.sponsorshipId,
    platform: row.platform,
    categories: row.categories ?? [],
    audienceBand: row.audienceBand,
    payoutUsd: row.payoutUsd,
    confidence: row.confidence,
    occurredAt: row.occurredAt,
    late: Boolean(row.late),
    text: [row.title, row.brandName, row.creatorTitle, row.evidence].filter(Boolean).join(" \n ").toLowerCase(),
  };
}

const arr = (xs: string[]) => sql.join(xs.map((x) => sql`${x}`), sql`, `);

/** One batch of events against everyone it may concern. Returns the new matches' count. */
async function matchBatch(events: MatchEvent[], cache: EntitlementCache, now: Date, stats: MatchStats, pass: PassState): Promise<void> {
  if (events.length === 0) return;
  const d = db();
  const kinds = [...new Set(events.map((x) => x.kind))];
  const brandIds = [...new Set(events.flatMap((x) => (x.parentBrandId != null ? [x.brandId, x.parentBrandId] : [x.brandId])))];
  const creatorIds = [...new Set(events.map((x) => x.creatorId).filter((n): n is number => n != null))];

  // Who could be concerned: users with a rule that may take one of these kinds, or a follow of one of these targets.
  const kindFilter = sql`(jsonb_typeof(${r.filters}->'kinds') is distinct from 'array' or jsonb_array_length(${r.filters}->'kinds') = 0 or ${r.filters}->'kinds' ?| array[${arr(kinds)}]::text[])`;
  const [ruleUsers, followRows] = await Promise.all([
    d.selectDistinct({ userId: r.userId }).from(r).where(and(eq(r.active, true), eq(r.paused, false), kindFilter)),
    d
      .selectDistinct({ userId: f.userId })
      .from(f)
      .where(or(and(eq(f.targetType, "brand"), inArray(f.targetId, brandIds)), creatorIds.length ? and(eq(f.targetType, "creator"), inArray(f.targetId, creatorIds)) : sql`false`)),
  ]);
  const followUserIds = new Set(followRows.map((x) => x.userId));
  const userIds = [...new Set([...ruleUsers.map((x) => x.userId), ...followUserIds])];
  if (userIds.length === 0) return;

  const candidates: MatchCandidate[] = [];
  for (let i = 0; i < userIds.length; i += 500) {
    const chunk = userIds.slice(i, i + 500);
    const followChunk = chunk.filter((id) => followUserIds.has(id));
    const [userRows, ruleRows, allFollows] = await Promise.all([
      d.select({ id: u.id, timezone: u.timezone, quietStart: u.quietStart, quietEnd: u.quietEnd }).from(u).where(inArray(u.id, chunk)),
      d
        .select({ id: r.id, userId: r.userId, name: r.name, filters: r.filters, cadence: r.cadence, createdAt: r.createdAt })
        .from(r)
        .where(and(inArray(r.userId, chunk), eq(r.active, true), eq(r.paused, false))),
      followChunk.length ? d.select().from(f).where(inArray(f.userId, followChunk)) : Promise.resolve([] as (typeof f.$inferSelect)[]),
    ]);
    // Names for "You follow …" (a follow may name the parent brand of the event's brand).
    const fBrandIds = [...new Set(allFollows.filter((x) => x.targetType === "brand").map((x) => x.targetId))];
    const fCreatorIds = [...new Set(allFollows.filter((x) => x.targetType === "creator").map((x) => x.targetId))];
    const [bNames, cNames] = await Promise.all([
      fBrandIds.length ? d.select({ id: b.id, name: b.name }).from(b).where(inArray(b.id, fBrandIds)) : Promise.resolve([]),
      fCreatorIds.length ? d.select({ id: c.id, name: c.title }).from(c).where(inArray(c.id, fCreatorIds)) : Promise.resolve([]),
    ]);
    const brandName = new Map(bNames.map((x) => [x.id, x.name]));
    const creatorName = new Map(cNames.map((x) => [x.id, x.name]));

    for (const user of userRows) {
      const ent = await entitlementsFor(cache, user.id);
      const limits = PLANS[ent.plan].limits;
      const mine = ruleRows.filter((x) => x.userId === user.id);
      const effRules = effectiveIds(mine, limits.rules);
      const rules: RuleRef[] = mine
        .filter((x) => effRules.has(x.id))
        .map((x) => ({ id: x.id, name: x.name, filters: readFilters(x.filters), cadence: (["instant", "daily", "weekly"].includes(x.cadence) ? x.cadence : "instant") as Cadence }));
      const myFollows = allFollows.filter((x) => x.userId === user.id).map((x) => ({ ...x, id: `${x.targetType}:${x.targetId}` }));
      const effB = effectiveIds(myFollows.filter((x) => x.targetType === "brand"), limits.brandFollows);
      const effC = effectiveIds(myFollows.filter((x) => x.targetType === "creator"), limits.creatorFollows);
      const follows: FollowRef[] = myFollows
        .filter((x) => effB.has(x.id) || effC.has(x.id))
        .map((x) => ({
          targetType: x.targetType as "brand" | "creator",
          targetId: x.targetId,
          name: (x.targetType === "brand" ? brandName.get(x.targetId) : creatorName.get(x.targetId)) ?? "a brand you follow",
        }));
      if (rules.length === 0 && follows.length === 0) continue;
      const ctx: UserCtx = { id: user.id, plan: ent.plan, timezone: safeZone(user.timezone), quietStart: user.quietStart, quietEnd: user.quietEnd };
      for (const ev of events) {
        const cand = matchForUser(ev, ctx, rules, follows, now);
        if (cand) candidates.push(cand);
      }
    }
  }
  if (candidates.length === 0) return;
  const capped = capCandidates(candidates, pass.taken);
  stats.capped += capped.dropped;
  candidates.length = 0;
  candidates.push(...capped.keep);
  if (candidates.length === 0) return;

  // Write: new rows only (a retried batch inserts nothing twice).
  const inserted = new Map<string, number>(); // `${user}:${event}` → match id
  for (let i = 0; i < candidates.length; i += 500) {
    const chunk = candidates.slice(i, i + 500);
    const rows = await d
      .insert(m)
      .values(chunk.map((x) => ({ userId: x.userId, eventId: x.eventId, ruleIds: x.ruleIds, viaFollow: x.viaFollow, reason: x.reason, mode: x.mode, dueAt: x.dueAt, state: "pending", createdAt: now })))
      .onConflictDoNothing({ target: [m.userId, m.eventId] })
      .returning({ id: m.id, userId: m.userId, eventId: m.eventId });
    for (const row of rows) {
      inserted.set(`${row.userId}:${row.eventId}`, row.id);
      pass.touched.add(row.userId);
    }
  }
  stats.matched += inserted.size;

  // The free plan's monthly instant alert: the most valuable new match of this pass, if the month's one is unused.
  const byUser = new Map<string, MatchCandidate[]>();
  for (const cand of candidates) if (inserted.has(`${cand.userId}:${cand.eventId}`)) byUser.set(cand.userId, [...(byUser.get(cand.userId) ?? []), cand]);
  for (const [userId, cands] of byUser) {
    const ent = await entitlementsFor(cache, userId);
    const perMonth = PLANS[ent.plan].limits.instantPerMonth;
    if (Number.isFinite(perMonth) === false || perMonth <= 0) continue;
    const best = pickFreeInstant(cands);
    if (!best) continue;
    if (!(await consumeUsage(userId, "instant", perMonth))) continue;
    const [usr] = await d.select({ timezone: u.timezone, quietStart: u.quietStart, quietEnd: u.quietEnd }).from(u).where(eq(u.id, userId)).limit(1);
    const dueAt = usr ? quietDueAt(now, safeZone(usr.timezone), usr.quietStart, usr.quietEnd) : now;
    await d.update(m).set({ mode: "instant", dueAt }).where(eq(m.id, inserted.get(`${userId}:${best.eventId}`)!));
    await d.update(u).set({ freeInstantUsedAt: now }).where(eq(u.id, userId));
    stats.freeInstant++;
  }

  // Rules that matched something new.
  const matchedRuleIds = [...new Set(candidates.filter((x) => inserted.has(`${x.userId}:${x.eventId}`)).flatMap((x) => x.ruleIds))];
  for (let i = 0; i < matchedRuleIds.length; i += 500) {
    await d.update(r).set({ lastMatchedAt: now }).where(inArray(r.id, matchedRuleIds.slice(i, i + 500)));
  }
}

/** Match every undispatched event, batch by batch, until done or the deadline. */
export async function runMatching(opts: { deadline: number; cache: EntitlementCache; now?: () => Date }): Promise<MatchStats> {
  const clock = opts.now ?? (() => new Date());
  const d = db();
  let cursor = await readCursor();
  const stats: MatchStats = { events: 0, eligible: 0, matched: 0, freeInstant: 0, capped: 0, overflowSkipped: 0, cursor };
  const pass: PassState = { taken: new Map(), touched: new Set() };
  for (;;) {
    if (Date.now() > opts.deadline) break;
    const rows = await loadBatch(cursor - LATE_COMMIT_WINDOW);
    if (rows.length === 0) break;
    const now = clock();
    const eligible = rows.filter(eventEligible).map(toMatchEvent);
    stats.events += rows.length;
    stats.eligible += eligible.length;
    await matchBatch(eligible, opts.cache, now, stats, pass);
    const ids = rows.map((x) => x.id);
    await d.update(e).set({ dispatchedAt: now }).where(and(inArray(e.id, ids), isNull(e.dispatchedAt)));
    const top = Math.max(cursor, ...ids);
    if (top !== cursor) {
      cursor = top;
      await writeCursor(cursor);
    }
    if (rows.length < BATCH) break;
  }
  stats.overflowSkipped = await skipPendingOverflow([...pass.touched]);
  stats.cursor = cursor;
  return stats;
}

/** Members who got new matches: pending ones beyond MAX_PENDING_PER_USER (oldest first) are skipped. */
async function skipPendingOverflow(userIds: string[]): Promise<number> {
  let skipped = 0;
  for (let i = 0; i < userIds.length; i += 500) {
    const chunk = userIds.slice(i, i + 500);
    const ranked = db()
      .select({ id: m.id, rn: sql<number>`row_number() over (partition by ${m.userId} order by ${m.id} desc)`.as("rn") })
      .from(m)
      .where(and(eq(m.state, "pending"), inArray(m.userId, chunk)))
      .as("ranked");
    const over = db().select({ id: ranked.id }).from(ranked).where(gt(ranked.rn, MAX_PENDING_PER_USER));
    const rows = await db().update(m).set({ state: "skipped" }).where(and(inArray(m.id, over), eq(m.state, "pending"))).returning({ id: m.id });
    skipped += rows.length;
  }
  return skipped;
}
