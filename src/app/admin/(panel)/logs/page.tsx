import { PAGE, notificationRows, opsLogRows, stripeEventRows } from "@/lib/admin/queries";
import { requireAdmin } from "@/lib/admin/guard";
import { brief, ms, pageParam, param, timeAgo, requestTime } from "@/lib/admin/format";
import { Code, FilterChip, Filters, Pager, Section, Table, When } from "../../_components/ui";

export const dynamic = "force-dynamic";

type Tab = "ops" | "deliveries" | "stripe";
const TABS: [Tab, string][] = [
  ["ops", "Ops events"],
  ["deliveries", "Alert deliveries"],
  ["stripe", "Stripe webhooks"],
];
const LEVELS = [
  ["", "Info+"],
  ["warn", "Warn+"],
  ["error", "Errors"],
  ["debug", "Everything"],
] as const;
const SOURCES = ["", "web", "cron", "ingest", "alerts", "billing", "worker"] as const;

/** Every log the system writes, filterable and paged, newest first. Admin actions are ops events "admin: …". */
export default async function AdminLogs({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireAdmin("/admin/logs");
  const sp = await searchParams;
  const t = (TABS.find(([k]) => k === param(sp, "t"))?.[0] ?? "ops") as Tab;
  const page = pageParam(sp);
  const level = LEVELS.find(([k]) => k === param(sp, "level"))?.[0] ?? "";
  const source = SOURCES.find((s) => s === param(sp, "source")) ?? "";
  const q = param(sp, "q").trim().slice(0, 80);
  const channel = ["push", "email", "webhook"].find((c) => c === param(sp, "channel")) ?? "";
  const status = ["sent", "failed", "skipped"].find((c) => c === param(sp, "status")) ?? "";
  const now = requestTime();

  const opsHref = (o: { level?: string; source?: string; q?: string }) => {
    const p = new URLSearchParams();
    const l = o.level ?? level;
    const s = o.source ?? source;
    const qq = o.q ?? q;
    if (l) p.set("level", l);
    if (s) p.set("source", s);
    if (qq) p.set("q", qq);
    const str = p.toString();
    return `/admin/logs${str ? `?${str}` : ""}`;
  };
  const delHref = (o: { channel?: string; status?: string }) => {
    const p = new URLSearchParams({ t: "deliveries" });
    const c = o.channel ?? channel;
    const st = o.status ?? status;
    if (c) p.set("channel", c);
    if (st) p.set("status", st);
    return `/admin/logs?${p.toString()}`;
  };

  return (
    <>
      <Filters>
        {TABS.map(([k, label]) => (
          <FilterChip key={k} href={k === "ops" ? "/admin/logs" : `/admin/logs?t=${k}`} on={t === k}>{label}</FilterChip>
        ))}
      </Filters>

      {t === "ops" && (
        <Section title="Ops events" aside="cycles, deploy fallback, admin sign-ins and actions, billing… debug rows hidden unless asked">
          <Filters>
            {LEVELS.map(([k, label]) => (
              <FilterChip key={k || "info"} href={opsHref({ level: k })} on={level === k}>{label}</FilterChip>
            ))}
            <span className="mx-1 text-ink-3">·</span>
            {SOURCES.map((s) => (
              <FilterChip key={s || "all"} href={opsHref({ source: s })} on={source === s}>{s || "All sources"}</FilterChip>
            ))}
            <form action="/admin/logs" method="get" className="ml-auto flex items-center gap-1.5">
              {level && <input type="hidden" name="level" value={level} />}
              {source && <input type="hidden" name="source" value={source} />}
              <input name="q" defaultValue={q} placeholder="message contains…" className="input !w-48 !py-1.5 !text-sm" aria-label="Search messages" />
              <button className="chip !px-3 !py-1.5 !text-xs" type="submit">Filter</button>
            </form>
          </Filters>
          <OpsTable level={level} source={source} q={q} page={page} base={opsHref({})} now={now} />
        </Section>
      )}

      {t === "deliveries" && (
        <Section title="Alert deliveries" aside="notifications: one row per push / email / webhook attempt">
          <Filters>
            {["", "push", "email", "webhook"].map((c) => (
              <FilterChip key={c || "all"} href={delHref({ channel: c })} on={channel === c}>{c || "All channels"}</FilterChip>
            ))}
            <span className="mx-1 text-ink-3">·</span>
            {["", "sent", "failed", "skipped"].map((s) => (
              <FilterChip key={s || "any"} href={delHref({ status: s })} on={status === s}>{s || "Any status"}</FilterChip>
            ))}
          </Filters>
          <DeliveriesTable channel={channel} status={status} page={page} base={delHref({})} now={now} />
        </Section>
      )}

      {t === "stripe" && (
        <Section title="Stripe webhook events" aside="ids kept for idempotency; payloads are not stored">
          <StripeTable page={page} now={now} />
        </Section>
      )}
    </>
  );
}

async function OpsTable({ level, source, q, page, base, now }: { level: string; source: string; q: string; page: number; base: string; now: number }) {
  const rows = await opsLogRows({ level: level || "info", source: source || undefined, q: q || undefined, page });
  return (
    <>
      <Table
        head={["At", "Source", "Level", "Message", "Data"]}
        empty="No events match."
        rows={rows.map((e) => [
          <When key="t" at={e.at} text={timeAgo(e.at, now)} />,
          e.source,
          <span key="l" className={e.level === "error" ? "text-bad" : e.level === "warn" ? "text-warn" : e.level === "debug" ? "text-ink-3" : ""}>{e.level}</span>,
          <span key="m" className="block max-w-[34rem] break-words">{e.message}</span>,
          <Code key="d" max={240}>{brief(e.data ?? {}, 240)}</Code>,
        ])}
      />
      <Pager base={base} page={page} count={rows.length} limit={PAGE} />
    </>
  );
}

async function DeliveriesTable({ channel, status, page, base, now }: { channel: string; status: string; page: number; base: string; now: number }) {
  const rows = await notificationRows({ channel: channel || undefined, status: status || undefined, page });
  return (
    <>
      <Table
        head={["At", "To", "Channel", "Match / digest", "Status", "Latency", "Provider id / error"]}
        empty="No deliveries match."
        rows={rows.map(({ n, email }) => [
          <When key="t" at={n.createdAt} text={timeAgo(n.createdAt, now)} />,
          <span key="e" className="break-all">{email ?? n.userId}</span>,
          n.channel,
          n.matchId ? `match #${n.matchId}` : n.digestId ? `digest #${n.digestId}` : "—",
          <span key="s" className={n.status === "sent" ? "text-ok" : n.status === "failed" ? "text-bad" : "text-ink-3"}>{n.status}</span>,
          ms(n.latencyMs),
          <Code key="p" max={120}>{n.error ?? n.providerId ?? ""}</Code>,
        ])}
      />
      <Pager base={base} page={page} count={rows.length} limit={PAGE} />
    </>
  );
}

async function StripeTable({ page, now }: { page: number; now: number }) {
  const rows = await stripeEventRows(page);
  return (
    <>
      <Table
        head={["Received", "Event id", "Type"]}
        empty="No webhook events yet."
        rows={rows.map((e) => [<When key="t" at={e.receivedAt} text={timeAgo(e.receivedAt, now)} />, <Code key="i">{e.id}</Code>, e.type])}
      />
      <Pager base="/admin/logs?t=stripe" page={page} count={rows.length} limit={PAGE} />
    </>
  );
}
