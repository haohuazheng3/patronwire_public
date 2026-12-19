import { errorGroups, errorSummary, opsLogRows, syncBufferedErrors } from "@/lib/admin/queries";
import { requireAdmin } from "@/lib/admin/guard";
import { brief, num, param, timeAgo, requestTime } from "@/lib/admin/format";
import { Code, FilterChip, Filters, More, Pill, Section, Stat, Table, When } from "../../_components/ui";
import { ActionButton } from "../../_components/client";

export const dynamic = "force-dynamic";

const SOURCES = ["server", "client", "cron", "worker", "edge"] as const;

export default async function AdminErrors({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireAdmin("/admin/errors");
  await syncBufferedErrors();
  const sp = await searchParams;
  const all = param(sp, "all") === "1";
  const source = SOURCES.find((s) => s === param(sp, "source")) ?? "";
  const now = requestTime();
  const [rows, summary, warnings] = await Promise.all([errorGroups({ all, source: source || undefined }), errorSummary(24), opsLogRows({ level: "warn" })]);
  const bySrc = new Map(summary.map((s) => [s.source, s]));
  const qs = (o: { all?: boolean; source?: string }) => {
    const p = new URLSearchParams();
    if (o.all ?? all) p.set("all", "1");
    const src = o.source ?? source;
    if (src) p.set("source", src);
    const s = p.toString();
    return `/admin/errors${s ? `?${s}` : ""}`;
  };
  return (
    <>
      <section className="grid grid-cols-2 gap-3 md:grid-cols-5">
        {SOURCES.map((s) => {
          const x = bySrc.get(s);
          return <Stat key={s} label={`${s} · 24 h`} value={num(x?.open ?? 0)} sub={`${num(x?.hits ?? 0)} hits · ${num(x?.groups ?? 0)} groups`} tone={x?.open ? "warn" : "ok"} href={qs({ source: s })} />;
        })}
      </section>

      <Section title="Error inbox" aside="grouped by fingerprint (numbers and IPs stripped) · a resolved group reopens when it happens again · browser and request errors wait in the object store and are folded in when this page loads (and daily)">
        <Filters>
          <FilterChip href={qs({ all: false })} on={!all}>Open</FilterChip>
          <FilterChip href={`/admin/errors?all=1${source ? `&source=${source}` : ""}`} on={all}>All</FilterChip>
          <span className="mx-1 text-ink-3">·</span>
          <FilterChip href={all ? "/admin/errors?all=1" : "/admin/errors"} on={!source}>Every source</FilterChip>
          {SOURCES.map((s) => (
            <FilterChip key={s} href={qs({ source: s })} on={source === s}>{s}</FilterChip>
          ))}
        </Filters>
        <Table
          head={["Last", "First", "Source", "Route", "Count", "Message", "Sample", "State", ""]}
          align={["left", "left", "left", "left", "right", "left", "left", "left", "left"]}
          empty={all ? "No errors recorded." : "No open errors."}
          rows={rows.map((e) => [
            <When key="l" at={e.lastSeenAt} text={timeAgo(e.lastSeenAt, now)} />,
            <When key="f" at={e.firstSeenAt} text={timeAgo(e.firstSeenAt, now)} />,
            <span key="s">
              {e.source}
              {e.severity === "warn" ? <span className="ml-1 text-warn">warn</span> : null}
            </span>,
            <Code key="r" max={40}>{e.route ?? "—"}</Code>,
            num(e.count),
            <span key="m" className="block max-w-[28rem] break-words text-ink">{e.message}</span>,
            <More key="x" text={e.sample ? JSON.stringify(e.sample, null, 2) : null} mono />,
            e.resolvedAt ? <span key="st" className="text-ink-3">resolved {timeAgo(e.resolvedAt, now)}</span> : <Pill key="st" tone="bad">open</Pill>,
            e.resolvedAt ? (
              <ActionButton key="a" endpoint="/api/admin/errors" body={{ fingerprint: e.fingerprint, action: "reopen" }} label="Reopen" doneLabel="Reopened" variant="quiet" />
            ) : (
              <ActionButton key="a" endpoint="/api/admin/errors" body={{ fingerprint: e.fingerprint, action: "resolve" }} label="Resolve" doneLabel="Resolved" />
            ),
          ])}
        />
      </Section>

      <Section title="Warnings & errors from the ops log" aside={<a className="underline" href="/admin/logs?level=warn">all →</a>}>
        <Table
          head={["At", "Source", "Level", "Message", "Data"]}
          rows={warnings.slice(0, 40).map((e) => [
            <When key="t" at={e.at} text={timeAgo(e.at, now)} />,
            e.source,
            <span key="l" className={e.level === "error" ? "text-bad" : "text-warn"}>{e.level}</span>,
            <span key="m" className="break-words">{e.message}</span>,
            <Code key="d">{brief(e.data ?? {}, 200)}</Code>,
          ])}
        />
      </Section>
    </>
  );
}
