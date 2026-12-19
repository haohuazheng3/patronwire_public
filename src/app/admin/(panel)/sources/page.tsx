import { sourcesWithCounts } from "@/lib/admin/queries";
import { requireAdmin } from "@/lib/admin/guard";
import { num, timeAgo, requestTime } from "@/lib/admin/format";
import { Empty, ExtLink, Pill, Section, When } from "../../_components/ui";
import { SourceControls } from "../../_components/forms";

export const dynamic = "force-dynamic";

const TOS_TONE: Record<string, "ok" | "warn" | "bad" | "idle"> = { allowed: "ok", rss_only: "ok", ambiguous: "warn", prohibited: "bad" };

export default async function AdminSources() {
  await requireAdmin("/admin/sources");
  const now = requestTime();
  const sources = await sourcesWithCounts();
  return (
    <Section title="Sources" aside="enabled = off is the one-switch takedown: the next hourly publish leaves that source's evidence out of every public snapshot">
      {sources.length === 0 ? (
        <Empty>No sources registered yet (the ingest seed creates them).</Empty>
      ) : (
        <div className="grid gap-3 lg:grid-cols-2">
          {sources.map((s) => (
            <div key={s.key} className="pane-2 min-w-0 p-4" style={!s.enabled ? { borderColor: "color-mix(in srgb, var(--bad) 35%, transparent)" } : undefined}>
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div>
                  <span className="text-base font-semibold text-ink">{s.name}</span> <code className="kbd">{s.key}</code>
                </div>
                <Pill tone={TOS_TONE[s.tosStatus] ?? "idle"}>{s.tosStatus}</Pill>
              </div>
              <p className="mt-1 text-xs text-ink-3">
                <span className="num">{num(s.sponsorships)}</span> sponsorships (<span className="num">{num(s.visible)}</span> visible) · last detection{" "}
                {s.lastAt ? <When at={s.lastAt} text={timeAgo(s.lastAt, now)} /> : "never"}
                {s.retentionDays ? ` · kept ${s.retentionDays} days` : ""}
                {s.reviewedAt ? ` · reviewed ${timeAgo(s.reviewedAt, now)}` : ""}
              </p>
              {s.tosUrl && (
                <p className="mt-1 text-xs">
                  Terms: <ExtLink href={s.tosUrl} />
                </p>
              )}
              <div className="mt-3">
                <SourceControls sourceKey={s.key} enabled={s.enabled} tosStatus={s.tosStatus} notes={s.notes} />
              </div>
            </div>
          ))}
        </div>
      )}
    </Section>
  );
}
