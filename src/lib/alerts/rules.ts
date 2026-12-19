/**
 * Alert rules: the filter shape stored in alert_rules.filters, its validation, and the pure matching of one rule
 * against one intel event. No database here (unit-tested in tests/alerts/rules.test.ts).
 */
import { z } from "zod";
import { AUDIENCE_BANDS, CATEGORY_BY_SLUG, EVENT_KINDS, PLATFORMS, type EventKind } from "@/lib/intel/taxonomy";
import { planRank, type PlanId } from "@/lib/plans";

export interface RuleFilters {
  /** Event kinds (taxonomy EVENT_KINDS). Empty = every kind the plan receives. */
  kinds: EventKind[];
  /** Niche slugs; empty = any niche. */
  categories: string[];
  /** Platforms of the sponsored creator / program; empty = any. */
  platforms: string[];
  /** Audience bands of the sponsored creator; empty = any size. */
  bands: string[];
  brandIds: number[];
  creatorIds: number[];
  /** Any of these words in the event title, brand, creator or evidence (case-insensitive). */
  keywords: string[];
  /** Program events only: the headline public payout must be at least this (USD). */
  minPayoutUsd: number | null;
}

export const EMPTY_FILTERS: RuleFilters = { kinds: [], categories: [], platforms: [], bands: [], brandIds: [], creatorIds: [], keywords: [], minPayoutUsd: null };

const KIND_IDS = EVENT_KINDS.map((k) => k.id) as [EventKind, ...EventKind[]];
const PLATFORM_IDS = PLATFORMS.map((p) => p.id) as [string, ...string[]];
const BAND_IDS = AUDIENCE_BANDS.map((b) => b.id) as [string, ...string[]];

const uniq = <T,>(a: T[]) => [...new Set(a)];

export const RuleFiltersSchema = z.object({
  kinds: z.array(z.enum(KIND_IDS)).max(KIND_IDS.length).default([]),
  categories: z.array(z.string().refine((s) => s in CATEGORY_BY_SLUG, "unknown category")).max(30).default([]),
  platforms: z.array(z.enum(PLATFORM_IDS)).max(PLATFORM_IDS.length).default([]),
  bands: z.array(z.enum(BAND_IDS)).max(BAND_IDS.length).default([]),
  brandIds: z.array(z.number().int().positive()).max(100).default([]),
  creatorIds: z.array(z.number().int().positive()).max(100).default([]),
  keywords: z.array(z.string().trim().min(2).max(40)).max(10).default([]),
  minPayoutUsd: z.number().int().min(0).max(1_000_000).nullable().default(null),
});

/** Validated, de-duplicated filters (throws ZodError on bad input). */
export function parseFilters(input: unknown): RuleFilters {
  const f = RuleFiltersSchema.parse(input ?? {});
  return {
    kinds: uniq(f.kinds),
    categories: uniq(f.categories),
    platforms: uniq(f.platforms),
    bands: uniq(f.bands),
    brandIds: uniq(f.brandIds),
    creatorIds: uniq(f.creatorIds),
    keywords: uniq(f.keywords.map((k) => k.toLowerCase())),
    minPayoutUsd: f.minPayoutUsd && f.minPayoutUsd > 0 ? f.minPayoutUsd : null,
  };
}

/** Whatever is stored (an older shape, a hand-edited row) read leniently: unknown values are dropped, never thrown. */
export function readFilters(raw: unknown): RuleFilters {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  const nums = (v: unknown) => (Array.isArray(v) ? v.map(Number).filter((n) => Number.isInteger(n) && n > 0) : []);
  const min = Number(o.minPayoutUsd);
  return {
    kinds: strs(o.kinds).filter((k): k is EventKind => (KIND_IDS as string[]).includes(k)),
    categories: strs(o.categories).filter((c) => c in CATEGORY_BY_SLUG),
    platforms: strs(o.platforms).filter((p) => (PLATFORM_IDS as string[]).includes(p)),
    bands: strs(o.bands).filter((b) => (BAND_IDS as string[]).includes(b)),
    brandIds: nums(o.brandIds),
    creatorIds: nums(o.creatorIds),
    keywords: strs(o.keywords).map((k) => k.toLowerCase().trim()).filter((k) => k.length >= 2),
    minPayoutUsd: Number.isFinite(min) && min > 0 ? Math.round(min) : null,
  };
}

const KIND_MIN_PLAN: Record<string, PlanId> = Object.fromEntries(EVENT_KINDS.map((k) => [k.id, k.minPlan]));

/** Does the plan receive this event kind at all? Unknown kinds: no. */
export function kindAllowed(plan: PlanId, kind: string): boolean {
  const min = KIND_MIN_PLAN[kind];
  return min !== undefined && planRank(plan) >= planRank(min);
}

/** The kinds a plan can put in a rule (the builder shows the rest locked). */
export function kindsForPlan(plan: PlanId): EventKind[] {
  return EVENT_KINDS.filter((k) => kindAllowed(plan, k.id)).map((k) => k.id);
}

/** What the matcher needs to know about one intel event. */
export interface MatchEvent {
  id: number;
  kind: string;
  brandId: number;
  parentBrandId: number | null;
  creatorId: number | null;
  programId: number | null;
  sponsorshipId: number | null;
  platform: string | null;
  categories: string[];
  audienceBand: string | null;
  payoutUsd: number | null;
  confidence: number;
  occurredAt: Date;
  /** The sponsorship was first seen more than 7 days after publication. */
  late: boolean;
  /** Lower-case text keywords are searched in: title, brand name, creator title, evidence snippet. */
  text: string;
}

/** Is this a program / campaign event (min-payout filters apply)? */
export function isProgramEvent(e: Pick<MatchEvent, "programId" | "kind">): boolean {
  return e.programId != null || e.kind.startsWith("program_") || e.kind.startsWith("campaign_");
}

/**
 * Pure: does this rule's filter set match the event? The plan gate (kindAllowed) is the caller's job.
 *  - kinds / categories / platforms / bands: empty = any.
 *  - bands only judge events about a creator; brand- or program-level events (no creator) pass a band filter.
 *  - platforms pass when the event has no platform (a brand-level event).
 *  - categories need the event to carry a niche: an unclassified event never matches a niche rule.
 *  - minPayoutUsd only judges program events, and a program with no stated payout fails it.
 */
export function ruleMatchesEvent(f: RuleFilters, e: MatchEvent): boolean {
  if (f.kinds.length && !f.kinds.includes(e.kind as EventKind)) return false;
  if (f.categories.length && !e.categories.some((c) => f.categories.includes(c))) return false;
  if (f.platforms.length && e.platform && !f.platforms.includes(e.platform)) return false;
  if (f.bands.length && e.creatorId != null && !(e.audienceBand && f.bands.includes(e.audienceBand))) return false;
  if (f.brandIds.length && !f.brandIds.includes(e.brandId) && !(e.parentBrandId != null && f.brandIds.includes(e.parentBrandId))) return false;
  if (f.creatorIds.length && !(e.creatorId != null && f.creatorIds.includes(e.creatorId))) return false;
  if (f.keywords.length && !f.keywords.some((k) => e.text.includes(k))) return false;
  if (f.minPayoutUsd != null && isProgramEvent(e) && !(e.payoutUsd != null && e.payoutUsd >= f.minPayoutUsd)) return false;
  return true;
}

/**
 * After a downgrade only the oldest `limit` entries stay in force (the rest are ignored, never deleted), so moving
 * back up restores them as they were. Ties on createdAt break on id so the choice is stable.
 */
export function effectiveIds<T extends { id: string; createdAt: Date }>(rows: T[], limit: number): Set<string> {
  if (!Number.isFinite(limit)) return new Set(rows.map((r) => r.id));
  const sorted = [...rows].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return new Set(sorted.slice(0, Math.max(0, limit)).map((r) => r.id));
}

/** A one-line description of a rule for lists and emails: "Pays creators under 100k · AI tools, VPN · Under 10k". */
export function describeFilters(f: RuleFilters): string {
  const parts: string[] = [];
  const kindName = (k: string) => EVENT_KINDS.find((x) => x.id === k)?.name ?? k;
  parts.push(f.kinds.length ? f.kinds.slice(0, 3).map(kindName).join(", ") + (f.kinds.length > 3 ? ` +${f.kinds.length - 3}` : "") : "Every alert type");
  if (f.categories.length) parts.push(f.categories.slice(0, 3).map((c) => CATEGORY_BY_SLUG[c]?.name ?? c).join(", ") + (f.categories.length > 3 ? ` +${f.categories.length - 3}` : ""));
  if (f.platforms.length) parts.push(f.platforms.map((p) => PLATFORMS.find((x) => x.id === p)?.name ?? p).join(", "));
  if (f.bands.length) parts.push(f.bands.map((b) => AUDIENCE_BANDS.find((x) => x.id === b)?.name ?? b).join(", "));
  if (f.keywords.length) parts.push(`“${f.keywords.slice(0, 3).join("”, “")}”`);
  if (f.minPayoutUsd != null) parts.push(`$${f.minPayoutUsd.toLocaleString("en-US")}+ programs`);
  return parts.join(" · ");
}
