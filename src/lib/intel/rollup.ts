/**
 * Counters on brands and creators, and stats_daily. Set-based SQL only (one UPDATE … FROM aggregate per pass), so a
 * pass costs a few statements regardless of size.
 *  - Incremental (hourly): brands / creators touched since the last pass (new sponsorships, status changes,
 *    program changes, signals).
 *  - Full (daily): every brand and creator (momentum and windows move with time), plus the last 60 days of
 *    stats_daily.
 * Counted rows are "public grade": active, not hidden, confidence ≥ CONFIDENCE.public, carrying a source URL, source
 * switched on (a source without a row counts as off), creator not hidden, and — until YT_DERIVED_PUBLIC=1 — not
 * YouTube (no cross-channel aggregation of API data).
 */
import { sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/db";
import { CONFIDENCE } from "./taxonomy";
import { ytDerivedPublic } from "./events";
import { getState, setState, timeLeft, type StageContext } from "./runs";
import { bigintArray } from "./sqlx";

const STATE_KEY = "intel:rollup:last";

/**
 * SQL predicate for public-grade sponsorships; `s` = sponsorships alias, `c` = creators alias. Fail-closed on the
 * source switch (only an existing, enabled sources row lets a row through) and never without a source URL: a
 * public fact always links to where it can be checked.
 */
export function publicGrade(s = "s", c = "c"): SQL {
  const S = sql.raw(s);
  const C = sql.raw(c);
  return sql`${S}.status = 'active' and not ${S}.hidden and ${S}.confidence >= ${CONFIDENCE.public}
    and ${S}.evidence_url is not null
    and not ${C}.hidden
    and exists (select 1 from sources src where src.key = ${S}.source and src.enabled)
    and (${S}.platform <> 'youtube' or ${ytDerivedPublic()})`;
}

function rowsOf<T>(res: unknown): T[] {
  return ((res as { rows?: T[] }).rows ?? []) as T[];
}

/** Brands whose counters may have moved since `since`. */
async function touchedBrands(since: Date): Promise<number[]> {
  const res = await db().execute(sql`
    select distinct brand_id as id from sponsorships where detected_at >= ${since}
    union select distinct brand_id from intel_events where brand_id is not null and occurred_at >= ${since}
    union select distinct brand_id from creator_programs where coalesce(last_changed_at, first_seen_at) >= ${since}
    union select distinct brand_id from brand_signals where detected_at >= ${since}
    limit 5000`);
  return rowsOf<{ id: string | number }>(res).map((r) => Number(r.id));
}

async function touchedCreators(since: Date): Promise<number[]> {
  const res = await db().execute(sql`select distinct creator_id as id from sponsorships where detected_at >= ${since} limit 5000`);
  return rowsOf<{ id: string | number }>(res).map((r) => Number(r.id));
}

export async function rollupBrands(ids: number[] | null): Promise<number> {
  if (ids && !ids.length) return 0;
  const scope = ids ? sql`where b2.id = any(${bigintArray(ids)})` : sql``;
  const scopeS = ids ? sql`and s.brand_id = any(${bigintArray(ids)})` : sql``;
  const res = await db().execute(sql`
    with agg as (
      select s.brand_id,
        count(*) filter (where s.observed_at >= now() - interval '30 days') as s30,
        count(*) filter (where s.observed_at >= now() - interval '90 days') as s90,
        count(*) as sall,
        count(distinct s.creator_id) filter (where s.observed_at >= now() - interval '90 days') as c90,
        coalesce(array_agg(distinct s.platform) filter (where s.observed_at >= now() - interval '365 days'), '{}') as plats,
        coalesce(bool_or(c.audience_band = 'nano' and s.observed_at >= now() - interval '180 days'), false) as small,
        min(s.observed_at) as first_obs,
        max(s.observed_at) as last_obs
      from sponsorships s join creators c on c.id = s.creator_id
      where ${publicGrade()} ${scopeS}
      group by s.brand_id
    ),
    prog as (
      select p.brand_id,
        bool_or(p.status = 'open') as has_open,
        max(coalesce(p.last_changed_at, p.first_seen_at)) as last_prog
      from creator_programs p
      where not p.hidden and p.review_state in ('auto', 'verified') ${ids ? sql`and p.brand_id = any(${bigintArray(ids)})` : sql``}
      group by p.brand_id
    ),
    sig as (
      select brand_id, max(observed_at) as last_sig from brand_signals ${ids ? sql`where brand_id = any(${bigintArray(ids)})` : sql``} group by brand_id
    ),
    x as (
      select b2.id,
        coalesce(agg.s30, 0)::int as s30, coalesce(agg.s90, 0)::int as s90, coalesce(agg.sall, 0)::int as sall,
        coalesce(agg.c90, 0)::int as c90, coalesce(agg.plats, '{}') as plats, coalesce(agg.small, false) as small,
        coalesce(prog.has_open, false) as has_open,
        greatest(agg.last_obs, prog.last_prog, sig.last_sig) as last_seen,
        case
          when agg.first_obs >= now() - interval '30 days' then 'new'
          when agg.last_obs >= now() - interval '30 days' then 'active'
          when agg.last_obs >= now() - interval '90 days' then 'cooling'
          else 'dormant'
        end as momentum
      from brands b2
      left join agg on agg.brand_id = b2.id
      left join prog on prog.brand_id = b2.id
      left join sig on sig.brand_id = b2.id
      ${scope}
    )
    update brands b set
      sponsorships_30d = x.s30, sponsorships_90d = x.s90, sponsorships_all = x.sall, creators_90d = x.c90,
      platforms = x.plats, small_creator_friendly = x.small, has_open_program = x.has_open,
      last_seen_at = coalesce(x.last_seen, b.last_seen_at), momentum = x.momentum, rolled_up_at = now(), updated_at = now()
    from x
    where b.id = x.id and (
      b.sponsorships_30d <> x.s30 or b.sponsorships_90d <> x.s90 or b.sponsorships_all <> x.sall or b.creators_90d <> x.c90
      or b.platforms is distinct from x.plats or b.small_creator_friendly <> x.small or b.has_open_program <> x.has_open
      or b.last_seen_at is distinct from coalesce(x.last_seen, b.last_seen_at) or b.momentum <> x.momentum or b.rolled_up_at is null
    )`);
  return (res as { rowCount?: number | null }).rowCount ?? 0;
}

export async function rollupCreators(ids: number[] | null): Promise<number> {
  if (ids && !ids.length) return 0;
  const res = await db().execute(sql`
    with x as (
      select c.id,
        (count(s.id) filter (where s.observed_at >= now() - interval '90 days'))::int as s90,
        count(s.id)::int as sall
      from creators c
      left join sponsorships s on s.creator_id = c.id and ${publicGrade()}
      ${ids ? sql`where c.id = any(${bigintArray(ids)})` : sql``}
      group by c.id
    )
    update creators c set sponsorships_90d = x.s90, sponsorships_all = x.sall, updated_at = now()
    from x where c.id = x.id and (c.sponsorships_90d <> x.s90 or c.sponsorships_all <> x.sall)`);
  return (res as { rowCount?: number | null }).rowCount ?? 0;
}

/** stats_daily for the last `days` days: sponsorships (by observed day, total + per platform), brands_new (first
 *  public sponsorship), events, plus today's snapshot counts (creators_tracked, programs_open). */
export async function rollupStatsDaily(days: number): Promise<number> {
  const res = await db().execute(sql`
    with s as (
      select s.observed_at::date as day, s.platform, s.brand_id from sponsorships s join creators c on c.id = s.creator_id
      where ${publicGrade()} and s.observed_at >= current_date - ${days}::int
    ),
    firsts as (
      select s.brand_id, min(s.observed_at)::date as day from sponsorships s join creators c on c.id = s.creator_id
      where ${publicGrade()} group by s.brand_id
    ),
    rows as (
      select day, 'sponsorships' as metric, '' as dim, count(*)::int as value from s group by day
      union all select day, 'sponsorships', platform, count(*)::int from s group by day, platform
      union all select day, 'brands_new', '', count(*)::int from firsts where day >= current_date - ${days}::int group by day
      union all select occurred_at::date, 'events', '', count(*)::int from intel_events where occurred_at >= current_date - ${days}::int and not backfill group by occurred_at::date
      union all select current_date, 'creators_tracked', '', count(*)::int from creators where tracked and not hidden
      union all select current_date, 'programs_open', '', count(*)::int from creator_programs where status = 'open' and not hidden and review_state in ('auto','verified')
    )
    insert into stats_daily (day, metric, dim, value)
    select day, metric, dim, value from rows
    on conflict (day, metric, dim) do update set value = excluded.value
    where stats_daily.value <> excluded.value`);
  return (res as { rowCount?: number | null }).rowCount ?? 0;
}

export async function runRollup(ctx: StageContext, full: boolean): Promise<void> {
  const started = new Date();
  const lastIso = await getState<string>(STATE_KEY);
  const since = lastIso ? new Date(new Date(lastIso).getTime() - 5 * 60_000) : new Date(0);
  if (full || !lastIso) {
    ctx.stats.brands = await rollupBrands(null);
    if (timeLeft(ctx) > 10_000) ctx.stats.creators = await rollupCreators(null);
    if (timeLeft(ctx) > 10_000) ctx.stats.statsRows = await rollupStatsDaily(60);
  } else {
    const [b, c] = await Promise.all([touchedBrands(since), touchedCreators(since)]);
    ctx.stats.touchedBrands = b.length;
    ctx.stats.touchedCreators = c.length;
    ctx.stats.brands = await rollupBrands(b);
    if (timeLeft(ctx) > 10_000) ctx.stats.creators = await rollupCreators(c);
    if (timeLeft(ctx) > 10_000) ctx.stats.statsRows = await rollupStatsDaily(2);
  }
  await setState(STATE_KEY, started.toISOString());
}
