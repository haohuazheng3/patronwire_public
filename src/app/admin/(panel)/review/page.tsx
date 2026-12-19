import { CATEGORIES, PAY_MODEL_NAME, PROGRAM_KIND_NAME, SPONSORSHIP_KIND_NAME } from "@/lib/intel/taxonomy";
import { requireAdmin } from "@/lib/admin/guard";
import { disputedSponsorships, pendingCandidates, pendingPrograms, recentlyDecidedCandidates } from "@/lib/admin/queries";
import { nameFromDomain } from "@/lib/admin/text";
import { num, timeAgo, requestTime } from "@/lib/admin/format";
import { Code, Empty, ExtLink, More, Pill, Section, Table, When } from "../../_components/ui";
import { ActionButton } from "../../_components/client";
import { PromoteForm } from "../../_components/forms";

export const dynamic = "force-dynamic";

const CATS = CATEGORIES.filter((c) => c.slug !== "other").map((c) => ({ slug: c.slug, name: c.name }));

function payLine(p: { payModel: string; payMin: number | null; payMax: number | null; commissionPct: number | null; cpmUsd: number | null }): string {
  const parts = [PAY_MODEL_NAME[p.payModel] ?? p.payModel];
  if (p.payMin != null || p.payMax != null) parts.push(`$${p.payMin ?? "?"}–$${p.payMax ?? "?"}`);
  if (p.commissionPct != null) parts.push(`${p.commissionPct}%`);
  if (p.cpmUsd != null) parts.push(`$${p.cpmUsd} CPM`);
  return parts.join(" · ");
}

export default async function AdminReview() {
  await requireAdmin("/admin/review");
  const now = requestTime();
  const [candidates, decided, programs, disputed] = await Promise.all([pendingCandidates(), recentlyDecidedCandidates(), pendingPrograms(), disputedSponsorships()]);
  return (
    <>
      <Section id="candidates" title={`Domain candidates · ${num(candidates.length)}${candidates.length >= 60 ? "+" : ""}`} aside="domains seen in sponsor positions that are not a brand yet · most creators first">
        {candidates.length === 0 ? (
          <Empty>No domains waiting. The pipeline adds one when an unknown domain shows up in a sponsor position.</Empty>
        ) : (
          <div className="grid gap-3 lg:grid-cols-2">
            {candidates.map((c) => (
              <div key={c.domain} className="pane-2 min-w-0 p-4">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <a href={`https://${c.domain}`} target="_blank" rel="noreferrer noopener" className="text-base font-semibold text-ink underline decoration-line-2 underline-offset-4">
                    {c.domain}
                  </a>
                  <span className="text-xs text-ink-3">
                    <span className="num">{num(c.creators)}</span> creators · <span className="num">{num(c.seen)}</span> sightings · last {timeAgo(c.lastSeenAt, now)}
                  </span>
                </div>
                {c.siteName && <p className="mt-1 text-xs text-ink-3">Site name: {c.siteName}</p>}
                {c.sampleEvidence && <p className="mt-2 rounded-[var(--r-sm)] bg-fill-1 p-2 text-[12.5px] leading-relaxed text-ink-2">“{c.sampleEvidence}”</p>}
                <div className="mt-3">
                  <PromoteForm domain={c.domain} suggestedName={c.siteName?.trim() || nameFromDomain(c.domain)} categories={CATS} />
                </div>
              </div>
            ))}
          </div>
        )}
      </Section>

      <Section id="programs" title={`Programs to check · ${num(programs.length)}`} aside="first extraction of a creator program: pending programs are not public and send no alerts">
        <Table
          head={["Brand", "Program", "Kind", "Pay", "Status", "Confidence", "Summary / requirements", "Seen", ""]}
          align={["left", "left", "left", "left", "left", "right", "left", "left", "left"]}
          empty="No programs waiting for review."
          rows={programs.map((p) => [
            <span key="b" className="font-medium text-ink">{p.brandName ?? "—"}<br /><Code max={30}>{p.brandDomain ?? ""}</Code></span>,
            <span key="t">{p.title}<br /><ExtLink href={p.url} />{p.applyUrl && p.applyUrl !== p.url ? <><br /><ExtLink href={p.applyUrl}>apply link</ExtLink></> : null}</span>,
            <span key="k">{PROGRAM_KIND_NAME[p.kind] ?? p.kind}<br /><span className="text-ink-3">{p.platformHost}</span></span>,
            payLine(p),
            p.status,
            <span key="c" className={p.confidence < 60 ? "text-warn" : ""}>{p.confidence}</span>,
            <More key="s" text={[p.summary, p.requirements].filter(Boolean).join("\n\n") || null} />,
            <When key="w" at={p.firstSeenAt} text={timeAgo(p.firstSeenAt, now)} />,
            <span key="a" className="flex flex-wrap gap-1">
              <ActionButton endpoint="/api/admin/programs" body={{ id: p.id, action: "approve" }} label="Approve" doneLabel="Verified" variant="ink" />
              <ActionButton endpoint="/api/admin/programs" body={{ id: p.id, action: "reject" }} label="Reject" doneLabel="Rejected" variant="quiet" />
            </span>,
          ])}
        />
      </Section>

      <Section id="disputed" title={`Disputed sponsorships · ${num(disputed.length)}`} aside="confirm keeps it public; hide retracts it (both take effect at the next publish)">
        <Table
          head={["Detected", "Brand", "Creator", "Kind", "Conf.", "Evidence", "Source", ""]}
          align={["left", "left", "left", "left", "right", "left", "left", "left"]}
          empty="No disputed sponsorships."
          rows={disputed.map((d) => [
            <When key="w" at={d.detectedAt} text={timeAgo(d.detectedAt, now)} />,
            d.brandName ?? "—",
            <span key="c">{d.creatorTitle ?? "—"}<br /><span className="text-ink-3">{d.platform}</span></span>,
            SPONSORSHIP_KIND_NAME[d.kind as keyof typeof SPONSORSHIP_KIND_NAME] ?? d.kind,
            d.confidence,
            <span key="e" className="block max-w-[26rem]"><More text={d.evidence} /><ExtLink href={d.evidenceUrl}>source</ExtLink></span>,
            d.source,
            <span key="a" className="flex flex-wrap gap-1">
              <ActionButton endpoint="/api/admin/sponsorships" body={{ id: d.id, action: "confirm" }} label="Confirm" doneLabel="Confirmed" variant="ink" />
              <ActionButton endpoint="/api/admin/sponsorships" body={{ id: d.id, action: "hide" }} label="Hide" doneLabel="Hidden" variant="quiet" />
            </span>,
          ])}
        />
      </Section>

      {decided.length > 0 && (
        <Section title="Recently decided candidates" aside="undo puts a domain back in the queue">
          <Table
            head={["Domain", "Decision", "Creators", "Last seen", ""]}
            align={["left", "left", "right", "left", "left"]}
            rows={decided.map((c) => [
              c.domain,
              <Pill key="p" tone={c.status === "promoted" ? "ok" : "idle"}>{c.status}</Pill>,
              num(c.creators),
              <When key="w" at={c.lastSeenAt} text={timeAgo(c.lastSeenAt, now)} />,
              c.status === "promoted" ? (
                <span key="a" className="text-xs text-ink-3">brand exists</span>
              ) : (
                <ActionButton key="a" endpoint="/api/admin/candidates" body={{ action: "pending", domain: c.domain }} label="Back to queue" doneLabel="Queued" variant="quiet" />
              ),
            ])}
          />
        </Section>
      )}
    </>
  );
}
