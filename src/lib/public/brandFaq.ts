/**
 * The FAQ on a brand page, written from the snapshot only. A question is included only when the data answers it;
 * answers lead with the answer (answer-first) and state their window ("in the public record", "last 90 days").
 * The same text feeds the visible FAQ and the FAQPage JSON-LD, so they can never disagree.
 */
import { PUBLIC_DELAY_DAYS, type BrandProfile } from "@/lib/readmodel/types";
import type { Qa } from "@/lib/seo/jsonld";
import { AUDIENCE_BANDS, type AudienceBand } from "@/lib/intel/taxonomy";
import { fmtDate, fmtInt, payHeadline, platformName, programKindName } from "./format";

function list(items: string[]): string {
  if (items.length <= 1) return items.join("");
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/**
 * Publication date of the newest sponsorship this page shows, or null when none is public yet. Only the snapshot's
 * rows count — never brand.lastSeenAt, which also moves with program-page changes and would read as a sponsorship
 * date that isn't on the page. Used by the FAQ (and its JSON-LD) and the "Last seen sponsoring" line.
 */
export function latestPublicSponsorship(p: Pick<BrandProfile, "sponsorships">): string | null {
  let best: string | null = null;
  let bestT = -Infinity;
  for (const r of p.sponsorships) {
    const t = Date.parse(r.observedAt);
    if (Number.isFinite(t) && t > bestT) {
      bestT = t;
      best = r.observedAt;
    }
  }
  return best;
}

export function brandFaq(p: BrandProfile): Qa[] {
  const b = p.brand;
  const out: Qa[] = [];
  // sponsorshipsAll counts every recorded sponsorship, including ones still inside the public delay; only the rows
  // in the snapshot are public, and the "most recent" date comes from those rows only (latestPublicSponsorship).
  const total = b.sponsorshipsAll;
  const latest = latestPublicSponsorship(p);

  // 1. Does it sponsor creators?
  if (total > 0) {
    out.push({
      q: `Does ${b.name} sponsor creators?`,
      a:
        `Yes. PatronWire has recorded ${fmtInt(total)} sponsorship${total === 1 ? "" : "s"} by ${b.name}` +
        (b.creators90d > 0 ? `, including ${fmtInt(b.creators90d)} creator${b.creators90d === 1 ? "" : "s"} in the last 90 days` : "") +
        (latest
          ? `. The most recent one we can show publicly was published on ${fmtDate(latest)}.`
          : `. None is public yet: sponsorships appear on public pages ${PUBLIC_DELAY_DAYS} days after the content was published.`),
    });
  } else if (p.programs.length > 0) {
    out.push({
      q: `Does ${b.name} sponsor creators?`,
      a: `${b.name} runs ${p.programs.length === 1 ? "a public creator program" : `${p.programs.length} public creator programs`}, but we have not yet recorded a disclosed sponsorship by ${b.name} in the public window.`,
    });
  }

  // 2. Platforms
  const platforms = Object.entries(p.totals.byPlatform)
    .filter(([, n]) => (n ?? 0) > 0)
    .sort((x, y) => (y[1] ?? 0) - (x[1] ?? 0));
  if (platforms.length > 0) {
    out.push({
      q: `Where does ${b.name} sponsor creators?`,
      a: `Mostly on ${list(platforms.slice(0, 3).map(([k, n]) => `${platformName(k).toLowerCase()} (${fmtInt(n ?? 0)})`))}, counting the sponsorships in our public record.`,
    });
  }

  // 3. Small creators
  const small = ((p.totals.byBand.nano ?? 0) + (p.totals.byBand.micro ?? 0)) as number;
  const known = AUDIENCE_BANDS.reduce((s, x) => s + ((p.totals.byBand[x.id as AudienceBand] ?? 0) as number), 0);
  if (known > 0) {
    out.push({
      q: `Does ${b.name} sponsor small creators?`,
      a:
        small > 0
          ? `Yes. ${fmtInt(small)} of the ${fmtInt(known)} sponsorships with a known audience size went to creators under 100k${(p.totals.byBand.nano ?? 0) > 0 ? `, ${fmtInt(p.totals.byBand.nano ?? 0)} of them under 10k` : ""}.`
          : `Not so far. All ${fmtInt(known)} sponsorships with a known audience size went to creators with 100k or more.`,
    });
  }

  // 4. Programs
  if (p.programs.length > 0) {
    const open = p.programs.filter((x) => x.status === "open");
    const shown = (open.length ? open : p.programs).slice(0, 3);
    out.push({
      q: `Does ${b.name} have a creator or affiliate program?`,
      a:
        `${open.length > 0 ? `Yes, ${open.length === 1 ? "one is" : `${open.length} are`} open` : "Yes, though none is open right now"}: ` +
        shown.map((x) => `${x.title} (${programKindName(x.kind).toLowerCase()}, ${payHeadline(x).toLowerCase()})`).join("; ") +
        ". Terms are copied from the program's own page, with the date we last checked.",
    });
  }

  // 5. How to pitch
  if (b.partnerUrl) {
    out.push({
      q: `How do I pitch ${b.name} for a sponsorship?`,
      a: `${b.name} lists a public page for creator and partnership enquiries; the link is under "Where to pitch" on this page. Pitch with your audience size, recent sponsors and a specific idea for ${b.name}.`,
    });
  } else if (total > 0) {
    out.push({
      q: `How do I pitch ${b.name} for a sponsorship?`,
      a: `We have not found a public partnerships page for ${b.name} yet. Creators it sponsored are listed on this page: their disclosures often name the agency or contact behind the deal.`,
    });
  }

  // 6. Who it sponsored
  if (p.topCreators.length > 0) {
    const top = p.topCreators.slice(0, 3);
    out.push({
      q: `Which creators has ${b.name} sponsored?`,
      a: `Among others: ${list(top.map((c) => `${c.title} (${c.count}×)`))}. The full list with dates and source links is on this page.`,
    });
  }

  return out;
}
