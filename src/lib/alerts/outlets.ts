/**
 * The member's own outlets (profiles table): validation, and the starter rule onboarding builds from the first one.
 * Pure except for the types; shared by /api/me/profiles and /api/me/onboard.
 */
import { z } from "zod";
import { AUDIENCE_BANDS, CATEGORY_BY_SLUG, PLATFORMS, audienceBand, type AudienceBand, type EventKind } from "@/lib/intel/taxonomy";
import { PLANS, type Cadence, type PlanId } from "@/lib/plans";
import { EMPTY_FILTERS, kindAllowed, type RuleFilters } from "./rules";

const PLATFORM_IDS = PLATFORMS.map((p) => p.id) as [string, ...string[]];

const HttpUrl = z
  .string()
  .trim()
  .max(500)
  .refine((s) => /^https?:\/\/[^\s/$.?#][^\s]*$/i.test(s), "must be a web address starting with https://");

export const ProfileInput = z.object({
  platform: z.enum(PLATFORM_IDS),
  url: HttpUrl.nullable().optional(),
  name: z.string().trim().max(120).nullable().optional(),
  /** Followers / subscribers / listeners per episode: the creator's own number. */
  audience: z.number().int().min(0).max(5_000_000_000).nullable().optional(),
  /** When the member picked a size range instead of a number. */
  audienceBand: z.enum(AUDIENCE_BANDS.map((b) => b.id) as [string, ...string[]]).nullable().optional(),
  categories: z.array(z.string().refine((s) => s in CATEGORY_BY_SLUG, "unknown category")).max(5).default([]),
});
export type ProfileInputT = z.infer<typeof ProfileInput>;

/** Edits: optional fields with no defaults (a default would wipe what the member did not touch). */
export const ProfilePatch = ProfileInput.extend({
  categories: z.array(z.string().refine((s) => s in CATEGORY_BY_SLUG, "unknown category")).max(5),
}).partial();

/** The band stored with a profile: from the number when there is one, else the picked range. */
export function bandOf(p: { audience?: number | null; audienceBand?: string | null }): AudienceBand | null {
  if (p.audience != null) return audienceBand(p.audience);
  const b = AUDIENCE_BANDS.find((x) => x.id === p.audienceBand);
  return b && b.id !== "unknown" ? b.id : null;
}

const BAND_ORDER: AudienceBand[] = ["nano", "micro", "mid", "macro", "mega"];

/** The member's band and its neighbours: "creators like you" spans one size step either way. */
export function nearbyBands(band: AudienceBand | null): AudienceBand[] {
  const i = band ? BAND_ORDER.indexOf(band) : -1;
  if (i < 0) return ["nano", "micro"];
  return BAND_ORDER.slice(Math.max(0, i - 1), i + 2);
}

/** The fastest cadence this plan allows on rules. */
export function fastestRuleCadence(plan: PlanId): Cadence {
  const allowed = PLANS[plan].limits.ruleCadences;
  return (["instant", "daily", "weekly"] as Cadence[]).find((c) => allowed.includes(c)) ?? "weekly";
}

/**
 * "Brands sponsoring creators in your niche": sponsorships in the member's niches, new paid programs there, and —
 * where the plan has it — brands seen sponsoring for the first time. Cadence: the fastest the plan allows (the
 * engine caps it again at send time).
 *
 * No size filter. A creator's size comes only from a published audience count (today: none for podcasts and
 * newsletters; YouTube subscriber counts once that connection is live), and a size filter rejects every creator
 * whose size is unknown — so a starter rule with bands would silently drop almost every sponsorship. Members can
 * add a size filter in the rule editor, which explains that it only matches creators with a known size. The
 * small_creator kind stays: it fires only for creators with a known audience under 100k.
 */
export function starterRule(input: { plan: PlanId; categories: string[]; platform: string | null; band: AudienceBand | null }): { name: string; filters: RuleFilters; cadence: Cadence } {
  const wanted: EventKind[] = ["small_creator", "sponsorship", "program_opened", "brand_new", "campaign_new"];
  const kinds = wanted.filter((k) => kindAllowed(input.plan, k));
  return {
    name: "Brands sponsoring creators in your niche",
    filters: { ...EMPTY_FILTERS, kinds, categories: input.categories.slice(0, 5) },
    cadence: fastestRuleCadence(input.plan),
  };
}
