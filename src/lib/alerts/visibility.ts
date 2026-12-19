/**
 * Is an intel event still something we may tell a member about? The same answer when an event is first matched
 * (match.ts eventEligible) and again right before anything goes out or is shown (events.ts → deliver, digest, inbox):
 * a sponsorship retracted or hidden by review, a creator taken off PatronWire (/remove), a program pulled back into
 * review, a brand hidden or a source switched off (sources.enabled = false) after the match was made all stop the
 * alert. Pure: unit-tested in tests/alerts/visibility.test.ts.
 */

export interface EventVisibility {
  /** null when the brand row is missing. */
  brandName: string | null;
  brandHidden: boolean | null;
  creatorId: number | null;
  creatorHidden: boolean | null;
  sponsorshipId: number | null;
  sHidden: boolean | null;
  /** sponsorships.status: active | source_gone | disputed | retracted. */
  sStatus: string | null;
  /** sources.enabled of the sponsorship's source (null when the source row is missing — treated as off). */
  sSourceOn: boolean | null;
  programId: number | null;
  pHidden: boolean | null;
  /** creator_programs.review_state: auto | verified | pending | rejected. */
  pReview: string | null;
  pSourceOn: boolean | null;
}

/**
 * Everything an event is about is still public: brand, creator, sponsorship, program and their sources. A source with
 * no sources row counts as off (fail closed), the same rule the snapshot publisher applies (readmodel/publish.ts).
 */
export function eventStillShown(row: EventVisibility): boolean {
  if (row.brandName == null || row.brandHidden) return false;
  if (row.creatorId != null && row.creatorHidden) return false;
  if (row.sponsorshipId != null && (row.sHidden || (row.sStatus != null && row.sStatus !== "active") || row.sSourceOn !== true)) return false;
  if (row.programId != null && (row.pHidden || row.pReview === "pending" || row.pReview === "rejected" || row.pSourceOn !== true)) return false;
  return true;
}
