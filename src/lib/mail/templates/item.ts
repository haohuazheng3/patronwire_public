/**
 * One matched event as an email block (HTML) and as plain text — shared by the instant alert and the digest.
 */
import { AUDIENCE_BANDS, PAY_MODEL_NAME, PLATFORM_NAME } from "@/lib/intel/taxonomy";
import type { EventView } from "@/lib/alerts/types";
import { BRAND, esc, href, link } from "./layout";

export interface MailItem {
  matchId: number;
  reason: string;
  event: EventView;
}

const bandName = (b: string | null) => AUDIENCE_BANDS.find((x) => x.id === b)?.name ?? null;

/** "Lenny's Podcast · Podcasts · 10k–100k" or "Flat fee · $500". */
export function metaLine(e: EventView): string {
  if (e.creator) {
    return [e.creator.title, PLATFORM_NAME[e.creator.platform] ?? e.creator.platform, bandName(e.creator.audienceBand)].filter(Boolean).join(" · ");
  }
  if (e.program || e.payModel) {
    const pay = e.payoutUsd != null ? `$${e.payoutUsd.toLocaleString("en-US")}` : null;
    return [e.program?.title ?? null, e.payModel ? PAY_MODEL_NAME[e.payModel] ?? null : null, pay].filter(Boolean).join(" · ");
  }
  return [e.brand.domain, e.platform ? PLATFORM_NAME[e.platform] ?? e.platform : null].filter(Boolean).join(" · ");
}

export function eyebrowText(e: EventView): string {
  return e.inferred ? `${e.kindName} · Inferred` : e.kindName;
}

export function itemUrls(it: MailItem, site: string) {
  const e = it.event;
  return {
    brand: `${site}/brands/${encodeURIComponent(e.brand.slug)}`,
    open: `${site}/dashboard?tab=inbox&m=${it.matchId}&from=email`,
    evidence: e.evidenceUrl,
    apply: e.program ? e.program.applyUrl ?? e.program.url ?? null : null,
  };
}

export function itemHtml(it: MailItem, site: string, opts: { snippet?: boolean } = {}): string {
  const e = it.event;
  const u = itemUrls(it, site);
  const links = [
    u.evidence ? link("See the evidence", u.evidence) : "",
    u.apply ? link("Apply", u.apply) : "",
    link("Open in PatronWire", u.open),
  ].filter(Boolean).join(` <span style="color:${BRAND.line}">|</span> `);
  const meta = metaLine(e);
  const snippet = opts.snippet && e.evidence
    ? `<div style="margin:8px 0 0;padding:8px 12px;border-left:3px solid ${BRAND.line};color:${BRAND.ink3};font-size:13px;line-height:1.5">“${esc(e.evidence)}”</div>`
    : "";
  return `<div style="padding:16px 0;border-top:1px solid ${BRAND.line}">
<div style="font-size:11px;letter-spacing:.12em;text-transform:uppercase;font-weight:700;color:${e.inferred ? BRAND.ink3 : BRAND.accentText}">${esc(eyebrowText(e))}</div>
<div style="margin:4px 0 0;font-size:16px;font-weight:600;line-height:1.35;color:${BRAND.ink}"><a href="${href(u.brand)}" style="color:${BRAND.ink};text-decoration:none">${esc(e.title)}</a></div>
${meta ? `<div style="margin:2px 0 0;font-size:13px;color:${BRAND.ink3}">${esc(meta)}</div>` : ""}
<div style="margin:6px 0 0;font-size:13px;color:${BRAND.ink2}">${esc(it.reason)}</div>
${snippet}
<div style="margin:8px 0 0;font-size:13px">${links}</div>
</div>`;
}

export function itemText(it: MailItem, site: string): string {
  const e = it.event;
  const u = itemUrls(it, site);
  return [
    `${eyebrowText(e).toUpperCase()}: ${e.title}`,
    metaLine(e),
    it.reason,
    u.evidence ? `Evidence: ${u.evidence}` : "",
    u.apply ? `Apply: ${u.apply}` : "",
    `Open: ${u.open}`,
  ].filter(Boolean).join("\n");
}
