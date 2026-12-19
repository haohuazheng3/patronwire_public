/** Deal tracker bodies (create / edit) and the stage bookkeeping (contacted / closed timestamps). Pure. */
import { z } from "zod";
import { PLATFORMS } from "@/lib/intel/taxonomy";
import { DEAL_STAGES, DELIVERABLES, type DealStage } from "./types";

const PLATFORM_IDS = PLATFORMS.map((p) => p.id) as [string, ...string[]];
const HttpUrl = z
  .string()
  .trim()
  .max(500)
  .refine((s) => /^(https?:\/\/|mailto:)\S+$/i.test(s), "must be a web address or mailto: link");

const fields = {
  brandName: z.string().trim().min(1, "brand name is required").max(120),
  stage: z.enum(DEAL_STAGES),
  /** Whole currency units from the form are converted by the page: cents here, ≤ $10M. */
  amountCents: z.number().int().min(0).max(1_000_000_000).nullable(),
  currency: z.string().regex(/^[A-Z]{3}$/, "3-letter currency code"),
  deliverable: z.enum(DELIVERABLES).nullable(),
  platform: z.enum(PLATFORM_IDS).nullable(),
  contactUrl: HttpUrl.nullable(),
  notes: z.string().max(2000).nullable(),
};

export const DealCreate = z.object({
  ...fields,
  stage: fields.stage.optional(),
  amountCents: fields.amountCents.optional(),
  currency: fields.currency.optional(),
  deliverable: fields.deliverable.optional(),
  platform: fields.platform.optional(),
  contactUrl: fields.contactUrl.optional(),
  notes: fields.notes.optional(),
  /** Quick-add from the inbox ("Pitch this brand"): the brand and the match come from the member's own match. */
  matchId: z.number().int().positive().optional(),
  brandSlug: z.string().max(160).optional(),
});

export const DealPatch = z
  .object(fields)
  .partial()
  .refine((v) => Object.keys(v).length > 0, "nothing to change");

/**
 * The id of the deal "Pitch this brand" makes from a match. Match ids are unique across members and a match belongs
 * to one member, so one match can only ever produce one deal row: a second pitch conflicts instead of duplicating.
 */
export function dealIdForMatch(matchId: number): string {
  return `dl_m${matchId}`;
}

const CLOSED: DealStage[] = ["signed", "paid", "lost"];
const PAST_CONTACT: DealStage[] = ["contacted", "replied", "negotiating", "signed", "paid"];

/** Timestamps that follow a stage change: first contact, and closing (cleared when a deal is reopened). */
export function stageStamps(prev: { stage: string; contactedAt: Date | null; closedAt: Date | null } | null, next: DealStage, now: Date): { contactedAt: Date | null; closedAt: Date | null } {
  const contactedAt = prev?.contactedAt ?? (PAST_CONTACT.includes(next) ? now : null);
  const wasClosed = prev ? CLOSED.includes(prev.stage as DealStage) : false;
  const closedAt = CLOSED.includes(next) ? (wasClosed && prev?.closedAt ? prev.closedAt : now) : null;
  return { contactedAt, closedAt };
}
