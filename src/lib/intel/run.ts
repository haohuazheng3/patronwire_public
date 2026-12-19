/**
 * One pipeline cycle; every stage is time-boxed and idempotent. Stages get absolute end times (a fraction of the
 * cycle budget) so a stage that finishes early hands its time to the next one; each writes an ingest_runs row.
 *  hourly: podcast feeds due, newsletter feeds due, Content Rewards campaigns, link-resolution backlog, YouTube
 *          WebSub queue (only with YOUTUBE_API_KEY), event catch-up, incremental rollup.
 *  daily:  program page checks, Dub marketplace, podcast discovery, YouTube 30-day refresh (only with the key),
 *          full rollup, retention.
 *  weekly: program discovery, ATS hiring signals, domain-candidate enrichment.
 * Publishing the read model is a separate step (lib/readmodel/publish.ts) so alerts can run in between.
 */
import { sql } from "drizzle-orm";
import { db, hasDatabase } from "@/lib/db";
import { enrichCandidates } from "./candidates";
import { emitSponsorshipEvents, isBackfill, type NewSponsorship } from "./events";
import { Fetcher } from "./fetcher";
import { resolveBacklog, type ResolveBudget } from "./resolve";
import { runRetention } from "./retention";
import { runRollup } from "./rollup";
import { runStage, timeLeft, type StageContext } from "./runs";
import { syncAts } from "./sources/ats";
import { syncContentRewards } from "./sources/contentRewards";
import { syncDub } from "./sources/dub";
import { pollNewsletters } from "./sources/newsletters";
import { discoverPodcasts, pollPodcasts } from "./sources/podcasts";
import { checkPrograms, discoverPrograms } from "./sources/programs";
import { drainYoutubeQueue, refreshYoutube, youtubeEnabled } from "./sources/youtube";
import type { BrandMini } from "./brands";

export type IngestCycle = "hourly" | "daily" | "weekly";

export interface StageResult {
  stage: string;
  ok: boolean;
  ms: number;
  stats: Record<string, number>;
  error?: string;
}

interface StageDef {
  name: string;
  /** Cumulative fraction of the cycle budget by which this stage must finish. */
  until: number;
  enabled?: () => boolean;
  run: (ctx: StageContext, f: Fetcher, budget: ResolveBudget) => Promise<void>;
}

/** Sponsorships detected in the last 24 h whose per-row event is missing (a stage hit its deadline mid-batch). */
export async function eventCatchUp(ctx: StageContext): Promise<void> {
  const res = await db().execute(sql`
    select s.id, s.brand_id, s.creator_id, s.content_item_id, s.platform, s.source, s.observed_at, s.detected_at,
      s.confidence, s.kind, s.late, c.title as c_title, c.categories as c_categories, c.audience_band as c_band, c.created_at as c_created,
      b.name as b_name, b.slug as b_slug, b.domain as b_domain, b.categories as b_categories, b.parent_id as b_parent,
      b.hidden as b_hidden, b.creators_90d as b_c90
    from sponsorships s
    join creators c on c.id = s.creator_id
    join brands b on b.id = s.brand_id
    where s.detected_at >= now() - interval '24 hours' and s.detected_at < now() - interval '10 minutes'
      and s.status = 'active' and not s.hidden
      and not exists (select 1 from intel_events e where e.dedupe_key = 'sp:' || s.brand_id || ':' || s.content_item_id)
    order by s.creator_id
    limit 500`);
  type Row = {
    id: string; brand_id: string; creator_id: string; content_item_id: string; platform: string; source: string; observed_at: string | Date; detected_at: string | Date;
    confidence: number; kind: string; late: boolean; c_title: string; c_categories: string[]; c_band: string | null; c_created: string | Date;
    b_name: string; b_slug: string; b_domain: string; b_categories: string[]; b_parent: string | null; b_hidden: boolean; b_c90: number;
  };
  const rows = ((res as unknown as { rows?: Row[] }).rows ?? []) as Row[];
  ctx.stats.missing = rows.length;
  const byCreator = new Map<number, Row[]>();
  for (const r of rows) byCreator.set(Number(r.creator_id), [...(byCreator.get(Number(r.creator_id)) ?? []), r]);
  let n = 0;
  for (const [creatorId, list] of byCreator) {
    if (timeLeft(ctx) < 5_000) break;
    const brands = new Map<number, BrandMini>();
    for (const r of list)
      brands.set(Number(r.brand_id), { id: Number(r.brand_id), name: r.b_name, slug: r.b_slug, domain: r.b_domain, categories: r.b_categories ?? [], parentId: r.b_parent === null ? null : Number(r.b_parent), hidden: r.b_hidden, creators90d: r.b_c90 });
    const ns: NewSponsorship[] = list.map((r) => ({
      id: Number(r.id),
      brandId: Number(r.brand_id),
      creatorId,
      contentItemId: Number(r.content_item_id),
      platform: r.platform,
      source: r.source,
      observedAt: new Date(r.observed_at),
      detectedAt: new Date(r.detected_at),
      confidence: r.confidence,
      kind: r.kind,
      backfill: r.late || isBackfill(new Date(r.observed_at), new Date(r.detected_at), new Date(r.c_created)),
    }));
    n += await emitSponsorshipEvents(ns, { id: creatorId, title: list[0].c_title, categories: list[0].c_categories ?? [], audienceBand: list[0].c_band }, brands);
  }
  ctx.stats.events = n;
}

const STAGES: Record<IngestCycle, StageDef[]> = {
  hourly: [
    { name: "podcasts", until: 0.4, run: (ctx, f, b) => pollPodcasts(ctx, f, b) },
    { name: "newsletters", until: 0.6, run: (ctx, f, b) => pollNewsletters(ctx, f, b) },
    { name: "content_rewards", until: 0.7, run: (ctx, f) => syncContentRewards(ctx, f) },
    {
      name: "links",
      until: 0.78,
      run: async (ctx, f) => {
        const r = await resolveBacklog(f, 120);
        Object.assign(ctx.stats, r);
      },
    },
    { name: "youtube_queue", until: 0.86, enabled: youtubeEnabled, run: (ctx, f, b) => drainYoutubeQueue(ctx, f, b) },
    { name: "events", until: 0.9, run: (ctx) => eventCatchUp(ctx) },
    { name: "rollup", until: 1, run: (ctx) => runRollup(ctx, false) },
  ],
  daily: [
    { name: "programs", until: 0.3, run: (ctx, f) => checkPrograms(ctx, f) },
    { name: "dub", until: 0.42, run: (ctx, f) => syncDub(ctx, f) },
    { name: "podcast_discovery", until: 0.6, run: (ctx, f) => discoverPodcasts(ctx, f) },
    // No `enabled` gate: the 30-day expiry of API data must run even after the key is removed (the stage itself
    // skips the API work without a key or with the youtube_api source switched off).
    { name: "youtube_refresh", until: 0.75, run: (ctx, f, b) => refreshYoutube(ctx, f, b) },
    { name: "rollup", until: 0.92, run: (ctx) => runRollup(ctx, true) },
    { name: "retention", until: 1, run: (ctx) => runRetention(ctx) },
  ],
  weekly: [
    { name: "program_discovery", until: 0.45, run: (ctx, f) => discoverPrograms(ctx, f) },
    { name: "ats", until: 0.8, run: (ctx, f) => syncAts(ctx, f) },
    { name: "candidates", until: 1, run: (ctx, f) => enrichCandidates(ctx, f) },
  ],
};

export async function runIngestCycle(cycle: IngestCycle, opts: { deadline: number }): Promise<StageResult[]> {
  if (!hasDatabase()) return [{ stage: "ingest", ok: false, ms: 0, stats: {}, error: "DATABASE_URL is not set" }];
  const t0 = Date.now();
  const total = Math.max(0, opts.deadline - t0);
  const fetcher = new Fetcher({ deadline: opts.deadline });
  const budget: ResolveBudget = { remaining: cycle === "hourly" ? 200 : 300 };
  const results: StageResult[] = [];
  for (const def of STAGES[cycle]) {
    if (def.enabled && !def.enabled()) continue;
    const end = Math.min(opts.deadline, t0 + Math.round(total * def.until));
    // A stage whose slice is already used up still gets a short window if the cycle has time left.
    const stageDeadline = end - Date.now() < 10_000 ? Math.min(opts.deadline, Date.now() + 10_000) : end;
    fetcher.deadline = stageDeadline;
    results.push(await runStage(`${cycle}:${def.name}`, stageDeadline, (ctx) => def.run(ctx, fetcher, budget)));
  }
  return results;
}
