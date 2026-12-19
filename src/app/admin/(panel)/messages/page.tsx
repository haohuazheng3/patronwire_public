import { env } from "@/lib/env";
import { requireAdmin } from "@/lib/admin/guard";
import { contactMessages, optOutRequests } from "@/lib/admin/queries";
import { ownPageTarget } from "@/lib/admin/text";
import { param, timeAgo, requestTime } from "@/lib/admin/format";
import { Code, ExtLink, FilterChip, Filters, More, Pill, Section, Table, When } from "../../_components/ui";
import { HandleControls } from "../../_components/forms";

export const dynamic = "force-dynamic";

const DAY = 86_400_000;

export default async function AdminMessages({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireAdmin("/admin/messages");
  const sp = await searchParams;
  const open = param(sp, "all") !== "1";
  const now = requestTime();
  const siteHost = new URL(env.siteUrl()).hostname;
  const [removals, contacts] = await Promise.all([optOutRequests({ open }), contactMessages({ open })]);
  return (
    <>
      <Filters>
        <FilterChip href="/admin/messages" on={open}>Open</FilterChip>
        <FilterChip href="/admin/messages?all=1" on={!open}>Everything</FilterChip>
      </Filters>

      <Section id="removals" title="Removal requests (/remove)" aside="promise: processed within 7 days · “Hide page” sets hidden on a PatronWire creator or brand page (gone from public snapshots at the next hourly publish)">
        <Table
          head={["Received", "Due", "Page / outlet", "From", "Relation", "Reason", ""]}
          empty={open ? "No open removal requests." : "No removal requests yet."}
          rows={removals.map((r) => {
            const age = now - r.createdAt.getTime();
            const dueIn = 7 * DAY - age;
            const target = ownPageTarget(r.url, siteHost);
            return [
              <When key="w" at={r.createdAt} text={timeAgo(r.createdAt, now)} />,
              r.processedAt ? (
                <span key="d" className="text-ink-3">done {timeAgo(r.processedAt, now)}</span>
              ) : (
                <Pill key="d" tone={dueIn < DAY ? "bad" : dueIn < 3 * DAY ? "warn" : "idle"}>{dueIn > 0 ? `${Math.ceil(dueIn / DAY)} d left` : `${Math.floor(-dueIn / DAY)} d late`}</Pill>
              ),
              <span key="u" className="block max-w-[18rem]">
                <ExtLink href={r.url} />
                {target ? <><br /><span className="text-[11px] text-ink-3">our {target.type} page · {target.slug}</span></> : null}
              </span>,
              <span key="e" className="break-all">
                <a className="underline" href={`mailto:${r.email}?subject=${encodeURIComponent("Your PatronWire removal request")}`}>{r.email}</a>
              </span>,
              r.relation ?? "—",
              <More key="r" text={r.reason} />,
              <HandleControls key="h" kind="opt_out" id={r.id} handled={Boolean(r.processedAt)} outcome={r.outcome} canHide={Boolean(target)} />,
            ];
          })}
        />
      </Section>

      <Section id="contact" title="Contact form" aside="the owner also gets each one by email with Reply-To set to the sender">
        <Table
          head={["Received", "From", "Topic", "Message", "IP", ""]}
          empty={open ? "No unanswered messages." : "No messages yet."}
          rows={contacts.map((c) => [
            <When key="w" at={c.createdAt} text={timeAgo(c.createdAt, now)} />,
            <span key="e" className="break-all">
              <a className="underline" href={`mailto:${c.email}?subject=${encodeURIComponent(`Re: your message to PatronWire${c.topic ? ` (${c.topic})` : ""}`)}`}>{c.email}</a>
            </span>,
            c.topic ?? "general",
            <span key="m" className="block max-w-[34rem]"><More text={c.message} lines={3} /></span>,
            c.ip ? <Code key="i" max={40}>{c.ip}</Code> : "—",
            <HandleControls key="h" kind="contact" id={c.id} handled={Boolean(c.handledAt)} />,
          ])}
        />
      </Section>
    </>
  );
}
