import { env } from "@/lib/env";
import { requireAdmin } from "@/lib/admin/guard";
import { REQUIRED_ENV, buildInfo, cycleStates, missingEnv, missingRecommended, probeDatabase, probeStore, type CycleState } from "@/lib/admin/health";
import { DB_LIMIT_BYTES, databaseSize, errorGroups, keyCounts, lastRunPerStage, oldestOpenOptOut, stageSummary, waitingCounts, syncBufferedErrors } from "@/lib/admin/queries";
import { bytes, brief, ms, num, timeAgo, requestTime } from "@/lib/admin/format";
import { Code, Dot, Empty, KV, Meter, Pill, Section, Stat, Table, When, type Tone } from "../_components/ui";
import { ActionButton } from "../_components/client";

export const dynamic = "force-dynamic";

function settled<T>(r: PromiseSettledResult<T>): T | null {
  return r.status === "fulfilled" ? r.value : null;
}

const CYCLE_LABEL: Record<CycleState["cycle"], string> = { hourly: "Hourly cycle", daily: "Daily cycle", weekly: "Weekly cycle" };

export default async function AdminOverview() {
  await requireAdmin("/admin");
  await syncBufferedErrors();
  const now = requestTime();
  const missing = missingEnv(REQUIRED_ENV);
  const softMissing = missingRecommended();
  const [storeR, dbR, sizeR, countsR, runsR, summaryR, waitR, errorsR, optOutR] = await Promise.allSettled([
    probeStore(env.isProd()),
    probeDatabase(),
    databaseSize(),
    keyCounts(),
    lastRunPerStage(),
    stageSummary(24),
    waitingCounts(),
    errorGroups({ limit: 8 }),
    oldestOpenOptOut(),
  ]);
  const store = settled(storeR);
  const database = settled(dbR);
  const size = settled(sizeR);
  const counts = settled(countsR) ?? {};
  const runs = settled(runsR) ?? [];
  const summary = new Map((settled(summaryR) ?? []).map((s) => [s.stage, s]));
  const waiting = settled(waitR);
  const errors = settled(errorsR) ?? [];
  const oldestOptOut = settled(optOutR);
  const cycles = cycleStates(store?.heartbeat ?? null, now);
  const build = buildInfo();

  const sizeTone: Tone = !size ? "idle" : size.bytes > DB_LIMIT_BYTES * 0.85 ? "bad" : size.bytes > DB_LIMIT_BYTES * 0.65 ? "warn" : "ok";
  const optOutAgeDays = oldestOptOut ? (now - oldestOptOut.getTime()) / 86_400_000 : 0;

  const board: { key: string; name: string; tone: Tone; value: string; detail: string }[] = [
    {
      key: "config",
      name: "Configuration",
      tone: missing.length ? "bad" : softMissing.length ? "warn" : "ok",
      value: missing.length ? `${missing.length} missing` : softMissing.length ? `${softMissing.length} recommended missing` : "complete",
      detail: [
        missing.length ? `required: ${missing.join(", ")}` : `${REQUIRED_ENV.length} required variables set`,
        ...softMissing.map((m) => `${m.name} not set — ${m.effect}`),
      ].join(" · "),
    },
    { key: "store", name: "Object store", tone: !store ? "bad" : store.ok ? "ok" : "bad", value: store?.ok ? "reachable" : "unreachable", detail: store?.detail ?? "probe failed" },
    { key: "db", name: "Database (Neon)", tone: database?.ok ? "ok" : "bad", value: database?.ok ? "answering" : "down", detail: database?.detail ?? "probe failed" },
    ...cycles.map((c) => ({ key: c.cycle, name: CYCLE_LABEL[c.cycle], tone: c.state as Tone, value: c.ageMin == null ? (c.state === "idle" ? "not run yet" : "no heartbeat") : timeAgo(c.at, now), detail: c.detail })),
  ];
  const problems = board.filter((b) => b.tone === "bad" || b.tone === "warn");
  const overall: Tone = board.some((b) => b.tone === "bad") ? "bad" : problems.length ? "warn" : "ok";

  return (
    <>
      <Section
        title="System status"
        aside={
          <span className="flex flex-wrap items-center gap-2">
            <Pill tone={overall}>{overall === "ok" ? "All systems healthy" : overall === "warn" ? `${problems.length} need attention` : `${board.filter((b) => b.tone === "bad").length} down`}</Pill>
            <span>
              build <Code>{build.build ? build.build.slice(0, 7) : "local"}</Code>
              {build.builtAt ? ` · built ${timeAgo(build.builtAt, now)}` : ""}
            </span>
          </span>
        }
      >
        {problems.length > 0 && (
          <ul className="mb-3 space-y-1 text-sm">
            {problems.map((p) => (
              <li key={p.key} className={p.tone === "bad" ? "text-bad" : "text-warn"}>
                <b>{p.name}:</b> {p.value} — {p.detail}
              </li>
            ))}
          </ul>
        )}
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {board.map((b) => (
            <div key={b.key} className="pane-2 p-4" style={b.tone === "bad" ? { borderColor: "color-mix(in srgb, var(--bad) 40%, transparent)" } : b.tone === "warn" ? { borderColor: "color-mix(in srgb, var(--warn) 40%, transparent)" } : undefined}>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-medium text-ink-2">
                  <Dot tone={b.tone} live={b.key === "hourly"} /> {b.name}
                </div>
                <span className="text-[10.5px] uppercase tracking-wider text-ink-3">{b.tone === "ok" ? "healthy" : b.tone === "warn" ? "attention" : b.tone === "bad" ? "down" : "idle"}</span>
              </div>
              <div className={`mt-2 text-lg font-semibold leading-tight ${b.tone === "bad" ? "text-bad" : b.tone === "warn" ? "text-warn" : ""}`}>{b.value}</div>
              <div className="mt-1 break-words text-xs leading-relaxed text-ink-3">{b.detail}</div>
            </div>
          ))}
        </div>
      </Section>

      <section className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Stat label="Domain candidates" value={waiting ? num(waiting.candidates) : "—"} sub="waiting for review" tone={waiting?.candidates ? "warn" : undefined} href="/admin/review#candidates" />
        <Stat label="Programs" value={waiting ? num(waiting.programs) : "—"} sub="first extraction to check" tone={waiting?.programs ? "warn" : undefined} href="/admin/review#programs" />
        <Stat label="Disputed" value={waiting ? num(waiting.disputed) : "—"} sub="sponsorships" tone={waiting?.disputed ? "warn" : undefined} href="/admin/review#disputed" />
        <Stat label="Removal requests" value={waiting ? num(waiting.optOuts) : "—"} sub={oldestOptOut ? `oldest ${timeAgo(oldestOptOut, now)} · 7-day promise` : "none open"} tone={optOutAgeDays > 5 ? "bad" : waiting?.optOuts ? "warn" : undefined} href="/admin/messages#removals" />
        <Stat label="Contact" value={waiting ? num(waiting.contact) : "—"} sub="unanswered" tone={waiting?.contact ? "warn" : undefined} href="/admin/messages#contact" />
        <Stat label="Open errors" value={waiting ? num(waiting.errors) : "—"} sub="error groups" tone={waiting?.errors ? "bad" : waiting ? "ok" : undefined} href="/admin/errors" />
      </section>

      <div className="grid gap-4 lg:grid-cols-[1.4fr_1fr]">
        <Section title="Pipeline · last run per stage" aside={<a href="/admin/pipeline" className="underline">history →</a>}>
          {runs.length === 0 ? (
            <Empty>No ingest runs recorded yet. The hourly cycle writes one row per stage (ingest_runs).</Empty>
          ) : (
            <Table
              head={["Stage", "Last run", "Result", "Took", "24 h runs", "24 h failed", "Stats"]}
              align={["left", "left", "left", "right", "right", "right", "left"]}
              rows={runs.map((r) => {
                const s = summary.get(r.stage);
                const took = r.finishedAt ? r.finishedAt.getTime() - r.startedAt.getTime() : null;
                return [
                  <b key="s" className="font-medium text-ink">{r.stage}</b>,
                  <When key="w" at={r.startedAt} text={timeAgo(r.startedAt, now)} />,
                  r.ok == null ? <Pill key="p" tone="idle">running</Pill> : r.ok ? <Pill key="p" tone="ok">ok</Pill> : <Pill key="p" tone="bad" title={r.error ?? undefined}>failed</Pill>,
                  ms(took),
                  num(s?.runs ?? 0),
                  <span key="f" className={s?.failed ? "text-bad" : ""}>{num(s?.failed ?? 0)}</span>,
                  <Code key="c" max={90}>{brief(r.stats ?? {}, 90)}</Code>,
                ];
              })}
            />
          )}
        </Section>

        <Section title="Neon storage" aside={size ? `${bytes(size.bytes)} of ${bytes(DB_LIMIT_BYTES)}` : "unavailable"}>
          {size ? (
            <>
              <Meter value={size.bytes} max={DB_LIMIT_BYTES} tone={sizeTone} />
              <p className="mt-2 text-xs text-ink-3">
                {Math.round((size.bytes / DB_LIMIT_BYTES) * 100)}% used. Rule: no raw HTML, evidence ≤ 280 characters, content_items only for detected sponsorships.
              </p>
              <div className="mt-3">
                <Table
                  head={["Table", "Rows (est.)", "Size"]}
                  align={["left", "right", "right"]}
                  rows={size.tables.slice(0, 12).map((t) => [t.table, num(t.rows), bytes(t.bytes)])}
                />
              </div>
            </>
          ) : (
            <Empty>Could not read the database size{database && !database.ok ? `: ${database.detail}` : "."}</Empty>
          )}
        </Section>
      </div>

      <div className="grid gap-4 lg:grid-cols-[1fr_1.4fr]">
        <Section title="Key tables" aside="planner estimates (no scans)">
          <KV
            rows={[
              ["Brands", num(counts.brands)],
              ["Creators tracked", num(counts.creators)],
              ["Content items", num(counts.content_items)],
              ["Sponsorships", num(counts.sponsorships)],
              ["Creator programs", num(counts.creator_programs)],
              ["Intel events", num(counts.intel_events)],
              ["Users", num(counts.users)],
              ["Subscriptions", num(counts.subscriptions)],
              ["Alert matches", num(counts.matches)],
              ["Push devices", num(counts.push_subscriptions)],
            ]}
          />
        </Section>

        <Section title="Open errors" aside={<a href="/admin/errors" className="underline">all errors →</a>}>
          <Table
            head={["Last seen", "Source", "Count", "Message", ""]}
            align={["left", "left", "right", "left", "left"]}
            empty="No open errors."
            rows={errors.map((e) => [
              <When key="w" at={e.lastSeenAt} text={timeAgo(e.lastSeenAt, now)} />,
              e.source,
              num(e.count),
              <span key="m" className="line-clamp-2 break-words">{e.message}</span>,
              <ActionButton key="a" endpoint="/api/admin/errors" body={{ fingerprint: e.fingerprint, action: "resolve" }} label="Resolve" doneLabel="Resolved" />,
            ])}
          />
        </Section>
      </div>
    </>
  );
}
