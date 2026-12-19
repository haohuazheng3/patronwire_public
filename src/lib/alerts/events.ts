/**
 * Event details for people: what an intel event is about (brand, creator, evidence, program), joined once for emails,
 * pushes and the dashboard inbox. Server only.
 */
import { eq, inArray } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db, schema } from "@/lib/db";
import { CONFIDENCE } from "@/lib/intel/taxonomy";
import { isInferred } from "@/lib/public/disclosure";
import type { SponsorshipRow } from "@/lib/readmodel/types";
import { kindName } from "./policy";
import type { EventView } from "./types";
import { eventStillShown } from "./visibility";

const { intelEvents: e, brands: b, creators: c, sponsorships: s, creatorPrograms: p } = schema;
const sSrc = alias(schema.sources, "ev_s_src");
const pSrc = alias(schema.sources, "ev_p_src");

/** Public evidence links only: http(s), ≤ 500 chars. */
export function safeUrl(u: string | null | undefined): string | null {
  if (!u || u.length > 500) return null;
  return /^https?:\/\//i.test(u) ? u : null;
}

type Row = Awaited<ReturnType<typeof selectRows>>[number];

function selectRows(ids: number[]) {
  return db()
    .select({
      id: e.id, kind: e.kind, title: e.title, occurredAt: e.occurredAt, confidence: e.confidence, platform: e.platform,
      audienceBand: e.audienceBand, categories: e.categories, payoutUsd: e.payoutUsd, payModel: e.payModel, detail: e.detail,
      eventCreatorId: e.creatorId, eventSponsorshipId: e.sponsorshipId, eventProgramId: e.programId,
      brandId: b.id, brandSlug: b.slug, brandName: b.name, brandDomain: b.domain, brandHidden: b.hidden,
      creatorId: c.id, creatorSlug: c.slug, creatorTitle: c.title, creatorPlatform: c.platform, creatorBand: c.audienceBand, creatorHidden: c.hidden,
      evidence: s.evidence, evidenceUrl: s.evidenceUrl, sSignals: s.signals, sKind: s.kind, sponsorshipHidden: s.hidden, sponsorshipStatus: s.status, sSourceOn: sSrc.enabled,
      programSlug: p.slug, programTitle: p.title, programUrl: p.url, programApply: p.applyUrl, programHidden: p.hidden, programReview: p.reviewState, pSourceOn: pSrc.enabled,
    })
    .from(e)
    .innerJoin(b, eq(b.id, e.brandId))
    .leftJoin(c, eq(c.id, e.creatorId))
    .leftJoin(s, eq(s.id, e.sponsorshipId))
    .leftJoin(sSrc, eq(sSrc.key, s.source))
    .leftJoin(p, eq(p.id, e.programId))
    .leftJoin(pSrc, eq(pSrc.key, p.source))
    .where(inArray(e.id, ids));
}

/**
 * Null when the event may no longer be shown: the same checks as matching (visibility.ts), so a sponsorship retracted,
 * a creator removed (/remove), a program back in review or a source switched off since the match never reaches a push,
 * an email, a digest or the inbox. The whole event goes, not just the creator: its title names the creator.
 */
export function toEventView(r: Row): EventView | null {
  const shown = eventStillShown({
    brandName: r.brandName, brandHidden: r.brandHidden,
    creatorId: r.eventCreatorId, creatorHidden: r.creatorHidden,
    sponsorshipId: r.eventSponsorshipId, sHidden: r.sponsorshipHidden, sStatus: r.sponsorshipStatus, sSourceOn: r.sSourceOn,
    programId: r.eventProgramId, pHidden: r.programHidden, pReview: r.programReview, pSourceOn: r.pSourceOn,
  });
  if (!shown) return null;
  const detail = (r.detail ?? {}) as Record<string, unknown>;
  const detailUrl = typeof detail.url === "string" ? detail.url : typeof detail.evidenceUrl === "string" ? detail.evidenceUrl : null;
  const creatorShown = r.creatorId != null && !r.creatorHidden && r.creatorSlug;
  const programShown = r.programSlug && !r.programHidden;
  return {
    id: r.id,
    kind: r.kind,
    kindName: kindName(r.kind),
    title: r.title,
    occurredAt: r.occurredAt.toISOString(),
    confidence: r.confidence,
    // Same rule as the public pages (lib/public/disclosure.ts): a sponsorship with no written disclosure is
    // "inferred" whatever its score, so the dashboard never calls something disclosed that the site calls inferred.
    inferred: r.eventSponsorshipId != null && r.sKind != null
      ? isInferred({ signals: r.sSignals ?? [], kind: r.sKind as SponsorshipRow["kind"], confidence: r.confidence })
      : r.confidence < CONFIDENCE.public,
    platform: r.platform,
    audienceBand: r.audienceBand,
    categories: r.categories ?? [],
    payoutUsd: r.payoutUsd,
    payModel: r.payModel,
    brand: { id: r.brandId, slug: r.brandSlug, name: r.brandName, domain: r.brandDomain },
    creator: creatorShown ? { id: r.creatorId!, slug: r.creatorSlug!, title: r.creatorTitle ?? "", platform: r.creatorPlatform ?? "", audienceBand: r.creatorBand ?? null } : null,
    evidence: r.sponsorshipHidden ? null : (r.evidence ?? null),
    evidenceUrl: r.sponsorshipHidden ? null : safeUrl(r.evidenceUrl) ?? safeUrl(detailUrl),
    program: programShown ? { slug: r.programSlug!, title: r.programTitle ?? "", url: safeUrl(r.programUrl) ?? "", applyUrl: safeUrl(r.programApply) } : null,
  };
}

/** Views for these event ids (events no longer shown — toEventView — are left out). */
export async function loadEventViews(ids: number[]): Promise<Map<number, EventView>> {
  const out = new Map<number, EventView>();
  const unique = [...new Set(ids)].filter((n) => Number.isInteger(n) && n > 0);
  for (let i = 0; i < unique.length; i += 500) {
    const rows = await selectRows(unique.slice(i, i + 500));
    for (const r of rows) {
      const v = toEventView(r);
      if (v) out.set(r.id, v);
    }
  }
  return out;
}
