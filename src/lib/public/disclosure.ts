/**
 * "Disclosed" vs "inferred", from what the detector actually saw (SponsorshipRow.signals), not from the confidence
 * score alone. A tracked paid-UTM link plus a promo code can score above the public threshold without the creator
 * writing a word of disclosure; calling that a disclosed "Paid sponsorship" would state something about a named
 * creator that the evidence doesn't show (internal notes red line 7: only "disclosed" or "inferred").
 *
 * Written-disclosure signals (lib/intel/detect.ts): a sponsor section header ("Sponsors:", "Presented by"), a
 * disclosure phrase ("sponsored by", "brought to you by"), a sponsor named in the title, a sponsor chapter marker,
 * an affiliate disclosure; plus a platform's own paid-promotion label ("flag", kind "declared"). Pure; tested.
 */
import { CONFIDENCE } from "@/lib/intel/taxonomy";
import type { SponsorshipRow } from "@/lib/readmodel/types";
import { kindName } from "./format";

export const DISCLOSURE_SIGNALS: readonly string[] = ["header_block", "disclosure", "title_tag", "chapter", "affiliate_disclosure", "flag"];

type Row = Pick<SponsorshipRow, "signals" | "kind" | "confidence">;

/** The creator (or the platform) disclosed it in writing. */
export function isDisclosed(r: Pick<SponsorshipRow, "signals" | "kind">): boolean {
  if (r.kind === "declared") return true;
  return (r.signals ?? []).some((s) => DISCLOSURE_SIGNALS.includes(s));
}

/** Shown as "Inferred": below the public confidence threshold, or no written disclosure at all. */
export function isInferred(r: Row): boolean {
  return r.confidence < CONFIDENCE.public || !isDisclosed(r);
}

/** The labels a row shows: its kind (an inferred paid one is only "likely") and why it is inferred. */
export function rowLabels(r: Row): { kind: string; inferred: string | null } {
  if (!isInferred(r)) return { kind: kindName(r.kind), inferred: null };
  const why = !isDisclosed(r)
    ? "From sponsor signals such as a tracked link or a promo code — no written disclosure we could read"
    : `Confidence ${r.confidence}/100 — below our public threshold of ${CONFIDENCE.public}`;
  return { kind: r.kind === "paid" ? "Likely sponsorship" : kindName(r.kind), inferred: why };
}
