import { env } from "@/lib/env";
import { requireAdmin } from "@/lib/admin/guard";
import { cycleStates, probeStore } from "@/lib/admin/health";
import { PAGE, ingestRuns, stageNames, stageSummary } from "@/lib/admin/queries";
import { brief, ms, num, pageParam, param, timeAgo, requestTime } from "@/lib/admin/format";
import { Code, Dot, FilterChip, Filters, More, Pager, Pill, Section, Table, When } from "../../_components/ui";

export const dynamic = "force-dynamic";

export default async function AdminPipeline({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireAdmin("/admin/pipeline");
  const sp = await searchParams;
  const stage = param(sp, "stage").slice(0, 40);
  const failed = param(sp, "failed") === "1";
  const page = pageParam(sp);
  const now = requestTime();
  const [store, stages, s24, s7d, runs] = await Promise.all([
    probeStore(env.isProd()),
    stageNames(),
    stageSummary(24),
    stageSummary(24 * 7),
    ingestRuns({ stage: stage || undefined, failed, page }),
  ]);
  const cycles = cycleStates(store.heartbeat, now);
  const week = new Map(s7d.map((s) => [s.stage, s]));
  const base = `/admin/pipeline?${new URLSearchParams({ ...(stage ? { stage } : {}), ...(failed ? { failed: "1" } : {}) }).toString()}`;
  const href = (o: { stage?: string; failed?: boolean }) => {
    const p = new URLSearchParams();
    const st = o.stage ?? stage;
    if (st) p.set("stage", st);
    if (o.failed ?? failed) p.set("failed", "1");
    const q = p.toString();
    return `/admin/pipeline${q ? `?${q}` : ""}`;
  };
  return (
    <>
      <Section title="Cycles" aside="Vercel Cron → /api/cron/{hourly,daily,weekly} at minute 7 · heartbeat in the object store (ops/heartbeat.json)">
        <div className="grid gap-3 sm:grid-cols-3">
          {cycles.map((c) => (
            <div key={c.cycle} className="pane-2 p-4">
              <div className="flex items-center gap-2 text-sm font-medium text-ink-2">
                <Dot tone={c.state} /> {c.cycle}
              </div>
              <div className="mt-2 text-lg font-semibold leading-tight">{c.at ? timeAgo(c.at, now) : c.state === "idle" ? "not run yet" : "no heartbeat"}</div>
              <div className="mt-1 text-xs leading-relaxed text-ink-3">
                {c.detail} · limit {c.limitMin >= 1440 ? `${Math.round(c.limitMin / 1440)} d` : `${c.limitMin} min`}
              </div>
            </div>
          ))}
        </div>
        {!store.ok && <p className="mt-3 text-sm text-bad">Object store: {store.detail}</p>}
      </Section>

      <Section title="Stages" aside="last 24 hours · last 7 days">
        <Table
          head={["Stage", "Runs 24 h", "Failed 24 h", "Avg 24 h", "Slowest 24 h", "Runs 7 d", "Failed 7 d", ""]}
          align={["left", "right", "right", "right", "right", "right", "right", "left"]}
          empty="No runs in the last 24 hours."
          rows={s24.map((s) => [
            <b key="s" className="font-medium text-ink">{s.stage}</b>,
            num(s.runs),
            <span key="f" className={s.failed ? "text-bad" : ""}>{num(s.failed)}</span>,
            ms(s.avgMs),
            ms(s.maxMs),
            num(week.get(s.stage)?.runs ?? 0),
            <span key="f7" className={week.get(s.stage)?.failed ? "text-bad" : ""}>{num(week.get(s.stage)?.failed ?? 0)}</span>,
            <a key="h" className="text-xs underline" href={href({ stage: s.stage })}>history</a>,
          ])}
        />
      </Section>

      <Section title="Run history" aside="ingest_runs, newest first">
        <Filters>
          <FilterChip href={href({ stage: "" })} on={!stage}>All stages</FilterChip>
          {stages.map((s) => (
            <FilterChip key={s} href={href({ stage: s })} on={stage === s}>{s}</FilterChip>
          ))}
          <span className="mx-1 text-ink-3">·</span>
          <FilterChip href={href({ failed: !failed })} on={failed}>Failed only</FilterChip>
        </Filters>
        <Table
          head={["Started", "Stage", "Runner", "Result", "Took", "Stats", "Error"]}
          align={["left", "left", "left", "left", "right", "left", "left"]}
          empty="No runs match."
          rows={runs.map((r) => [
            <When key="t" at={r.startedAt} text={timeAgo(r.startedAt, now)} />,
            r.stage,
            r.runner,
            r.ok == null ? <Pill key="p" tone="idle">running</Pill> : r.ok ? <Pill key="p" tone="ok">ok</Pill> : <Pill key="p" tone="bad">failed</Pill>,
            ms(r.finishedAt ? r.finishedAt.getTime() - r.startedAt.getTime() : null),
            <Code key="s" max={220}>{brief(r.stats ?? {}, 220)}</Code>,
            <More key="e" text={r.error} mono />,
          ])}
        />
        <Pager base={base} page={page} count={runs.length} limit={PAGE} />
      </Section>
    </>
  );
}
