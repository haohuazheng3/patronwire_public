/**
 * Weekly domain-candidate enrichment. Unknown sponsor domains wait in domain_candidates (sightings in the object
 * store). This pass:
 *  - promotes candidates whose stored sightings now show ≥2 distinct creators with disclosure-backed rows (the
 *    same rule as inline promotion; covers promotions that ran out of time);
 *  - fetches the homepage of the most-seen pending candidates once to record the site's own name (for the admin
 *    review queue) and rejects parked or dead domains.
 * Nothing here invents brand facts: names come from the site itself, or stay empty.
 */
import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getJson } from "@/lib/readmodel/store";
import { candidateKey, homepageFacts, type CandidateFile } from "./brands";
import { isInfraDomain } from "./domains";
import type { Fetcher } from "./fetcher";
import { promoteFile } from "./pipeline";
import { bump, mapLimit, timeLeft, type StageContext } from "./runs";
import { CONFIDENCE } from "./taxonomy";

export function qualifies(file: CandidateFile): boolean {
  const creators = new Set(file.sightings.filter((s) => s.cand.disclosed && s.cand.confidence >= CONFIDENCE.feed).map((s) => s.creatorId));
  return creators.size >= 2;
}

export async function enrichCandidates(ctx: StageContext, f: Fetcher): Promise<void> {
  // 1) Promotion catch-up.
  const multi = await db()
    .select({ domain: schema.domainCandidates.domain })
    .from(schema.domainCandidates)
    .where(and(eq(schema.domainCandidates.status, "pending"), sql`${schema.domainCandidates.creators} >= 2`))
    .orderBy(desc(schema.domainCandidates.creators))
    .limit(50);
  for (const { domain } of multi) {
    if (timeLeft(ctx) < 30_000) break;
    if (isInfraDomain(domain)) {
      await db().update(schema.domainCandidates).set({ status: "infra" }).where(eq(schema.domainCandidates.domain, domain));
      continue;
    }
    const file = await getJson<CandidateFile>(candidateKey(domain), { noCache: true });
    if (!file || !qualifies(file)) continue;
    const r = await promoteFile(domain, file, f);
    if (r) {
      bump(ctx.stats, "promoted");
      bump(ctx.stats, "sponsorships", r.sponsorships);
    }
  }
  // 2) Site names for the review queue.
  const pending = await db()
    .select({ domain: schema.domainCandidates.domain })
    .from(schema.domainCandidates)
    .where(and(eq(schema.domainCandidates.status, "pending"), or(isNull(schema.domainCandidates.siteName), sql`${schema.domainCandidates.siteName} = ''`)))
    .orderBy(desc(schema.domainCandidates.seen))
    .limit(60);
  const infra = pending.filter((p) => isInfraDomain(p.domain)).map((p) => p.domain);
  if (infra.length) await db().update(schema.domainCandidates).set({ status: "infra" }).where(inArray(schema.domainCandidates.domain, infra));
  await mapLimit(
    pending.filter((p) => !isInfraDomain(p.domain)),
    6,
    async ({ domain }) => {
      const res = await f.fetch(`https://${domain}/`, { accept: "text/html", maxBytes: 1024 * 1024, timeoutMs: 15_000, retries: 1 });
      if (res.error === "deadline") return;
      if (!res.ok || !res.text) {
        if (res.status === 404 || res.status === 410 || (res.status === 0 && res.error && /ENOTFOUND|getaddrinfo/i.test(res.error))) {
          await db().update(schema.domainCandidates).set({ status: "rejected" }).where(eq(schema.domainCandidates.domain, domain));
          bump(ctx.stats, "dead");
        }
        return;
      }
      const facts = homepageFacts(res.text, res.finalUrl, domain);
      if (facts.parked) {
        await db().update(schema.domainCandidates).set({ status: "rejected" }).where(eq(schema.domainCandidates.domain, domain));
        bump(ctx.stats, "parked");
        return;
      }
      if (facts.name) {
        await db().update(schema.domainCandidates).set({ siteName: facts.name.slice(0, 80) }).where(eq(schema.domainCandidates.domain, domain));
        bump(ctx.stats, "named");
      }
    },
    () => timeLeft(ctx) < 15_000,
  );
}
