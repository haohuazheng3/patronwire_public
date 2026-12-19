import { inboxMessages } from "@/lib/admin/queries";
import { requireAdmin } from "@/lib/admin/guard";
import { timeAgo, requestTime } from "@/lib/admin/format";
import { Empty, More, Pill, Section, When, type Tone } from "../../_components/ui";

export const dynamic = "force-dynamic";

function verdictTone(v: string | undefined): Tone {
  if (!v) return "idle";
  if (v === "pass") return "ok";
  if (v === "none" || v === "neutral" || v === "softfail" || v === "temperror") return "warn";
  return "bad";
}

/**
 * test@patronwire.com (and test+anything@): Cloudflare Email Routing → infra/workers/mail → /api/inbox/ingest.
 * Send a real alert, digest or sign-in code here to see what arrived and how the receiving side judged it.
 */
export default async function AdminInbox() {
  await requireAdmin("/admin/inbox");
  const now = requestTime();
  const mail = await inboxMessages(60);
  return (
    <Section title="test@patronwire.com" aside="deliverability checks · SPF / DKIM / DMARC as the receiving Cloudflare server judged them">
      {mail.length === 0 ? (
        <Empty>Nothing received yet. Email test@patronwire.com (or test+anything@) once Email Routing points at the patronwire-mail worker.</Empty>
      ) : (
        <ul className="grid gap-3">
          {mail.map((m) => (
            <li key={m.id} className="pane-2 min-w-0 p-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <p className="min-w-0 break-words font-semibold text-ink">{m.subject || "(no subject)"}</p>
                <span className="text-xs text-ink-3">
                  <When at={m.receivedAt} text={timeAgo(m.receivedAt, now)} />
                </span>
              </div>
              <p className="mt-1 break-all text-xs text-ink-3">
                from <span className="text-ink-2">{m.from}</span> to <span className="text-ink-2">{m.to}</span>
              </p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {(["spf", "dkim", "dmarc"] as const).map((k) => (
                  <Pill key={k} tone={verdictTone(m.auth?.[k])}>
                    {k.toUpperCase()} {m.auth?.[k] ?? "?"}
                  </Pill>
                ))}
                {m.headers?.["list-unsubscribe"] ? <Pill tone="ok">List-Unsubscribe</Pill> : null}
              </div>
              <div className="mt-3 text-[13px] text-ink-2">
                <More text={m.text} lines={4} />
              </div>
              {m.headers && (
                <details className="mt-2 text-xs">
                  <summary className="cursor-pointer text-ink-3">Headers</summary>
                  <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-[var(--r-sm)] bg-fill-1 p-2 font-mono text-[11px]">
                    {Object.entries(m.headers)
                      .map(([k, v]) => `${k}: ${v}`)
                      .join("\n")}
                  </pre>
                </details>
              )}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
