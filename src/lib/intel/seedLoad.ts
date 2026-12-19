/**
 * Loads the seed files into Postgres, idempotently (see scripts/seed.ts). Safe to re-run: every write is
 * ON CONFLICT, and nothing the pipeline or a reviewer changed is overwritten — existing brands keep their name, slug
 * and review fields (only an empty website / categories / partner page is filled), existing programs belong to the
 * daily program check, and a source's `enabled` switch is only set when its row is first created (except that a
 * source whose terms are now "prohibited" is switched off).
 */
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { assignSlugs, planAliases, type SeedBrand, type Seeds } from "./seeds";
import { upsertCreators } from "./feedPoll";
import { refreshOpenProgramFlag } from "./sources/programs";
import { slugify } from "./text";

const DAY = 86_400_000;

function chunks<T>(xs: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

/** Callers validate first (validateSeeds); this only writes. */
export async function loadSeedData(seeds: Seeds, log: (line: string) => void = () => {}): Promise<void> {
  const d = db();
  const now = new Date();

  // 1. Sources: metadata refreshed, `enabled` only on first insert (the admin kill switch wins afterwards).
  for (const s of seeds.sources) {
    await d
      .insert(schema.sources)
      .values({ key: s.key, name: s.name, tosUrl: s.tosUrl, tosStatus: s.tosStatus, enabled: s.enabled, retentionDays: s.retentionDays, notes: s.notes, reviewedAt: new Date(`${seeds.verifiedAt.sources}T00:00:00Z`) })
      .onConflictDoUpdate({
        target: schema.sources.key,
        set: {
          name: s.name,
          tosUrl: s.tosUrl,
          tosStatus: s.tosStatus,
          retentionDays: s.retentionDays,
          notes: s.notes,
          reviewedAt: new Date(`${seeds.verifiedAt.sources}T00:00:00Z`),
          // A source the terms now prohibit is switched off even if it existed.
          ...(s.tosStatus === "prohibited" ? { enabled: false } : {}),
        },
      });
  }
  log(`sources: ${seeds.sources.length} upserted`);

  // 2. Brands.
  const byDomain = new Map<string, SeedBrand>(seeds.brands.map((b) => [b.domain, b]));
  const existing = new Map<string, { id: number; slug: string }>();
  for (const part of chunks([...byDomain.keys()], 500)) {
    for (const r of await d.select({ id: schema.brands.id, slug: schema.brands.slug, domain: schema.brands.domain }).from(schema.brands).where(inArray(schema.brands.domain, part))) {
      existing.set(r.domain, { id: r.id, slug: r.slug });
    }
  }
  const fresh = seeds.brands.filter((b) => !existing.has(b.domain));
  const takenSlugs = new Set<string>();
  const wanted = [...new Set(fresh.flatMap((b) => [slugify(b.name), slugify(b.domain)]).filter(Boolean))];
  for (const part of chunks(wanted, 500)) {
    for (const r of await d.select({ slug: schema.brands.slug }).from(schema.brands).where(sql`${schema.brands.slug} like any(${sql.param(part.map((w) => `${w}%`))}::text[])`)) takenSlugs.add(r.slug);
  }
  const slugFor = assignSlugs(fresh.map((b) => ({ key: b.domain, name: b.name, domain: b.domain })), takenSlugs);
  let brandsNew = 0;
  for (const part of chunks(fresh, 100)) {
    const rows = await d
      .insert(schema.brands)
      .values(
        part.map((b) => ({
          slug: slugFor.get(b.domain)!,
          name: b.name,
          domain: b.domain,
          website: b.website,
          categories: b.categories,
          firstSeenAt: now,
          reviewed: false,
        })),
      )
      .onConflictDoNothing()
      .returning({ id: schema.brands.id, domain: schema.brands.domain, slug: schema.brands.slug });
    brandsNew += rows.length;
    for (const r of rows) existing.set(r.domain, { id: r.id, slug: r.slug });
  }
  // Fill empty website / categories on brands the pipeline created first.
  for (const b of seeds.brands) {
    const e = existing.get(b.domain);
    if (!e) continue;
    await d.execute(sql`
      update brands set
        website = coalesce(website, ${b.website}),
        categories = case when cardinality(categories) = 0 then ${sql.param(b.categories)}::text[] else categories end
      where id = ${e.id} and (website is null or cardinality(categories) = 0)`);
  }
  // Re-read ids for any brand inserted concurrently.
  const missing = seeds.brands.filter((b) => !existing.has(b.domain)).map((b) => b.domain);
  if (missing.length) {
    for (const r of await d.select({ id: schema.brands.id, slug: schema.brands.slug, domain: schema.brands.domain }).from(schema.brands).where(inArray(schema.brands.domain, missing))) existing.set(r.domain, { id: r.id, slug: r.slug });
  }
  log(`brands: ${brandsNew} new, ${seeds.brands.length - brandsNew} already present`);

  // 3. Aliases (domain / name / shortlink …), first owner wins.
  const aliasRows = planAliases(seeds.brands).map((a) => ({ brandId: existing.get(a.domain)?.id, kind: a.kind, value: a.value, ambiguous: a.ambiguous, source: "seed" }));
  let aliasesNew = 0;
  for (const part of chunks(aliasRows.filter((a): a is typeof a & { brandId: number } => typeof a.brandId === "number"), 500)) {
    aliasesNew += (await d.insert(schema.brandAliases).values(part).onConflictDoNothing().returning({ id: schema.brandAliases.id })).length;
  }
  log(`aliases: ${aliasesNew} new of ${aliasRows.length}`);

  // 4. Parents (only where the seed states one and none is set yet).
  let parents = 0;
  for (const b of seeds.brands) {
    if (!b.parent) continue;
    const child = existing.get(b.domain);
    const parent = existing.get(b.parent);
    if (!child || !parent || child.id === parent.id) continue;
    parents += (await d.update(schema.brands).set({ parentId: parent.id }).where(and(eq(schema.brands.id, child.id), isNull(schema.brands.parentId))).returning({ id: schema.brands.id })).length;
  }
  log(`parents: ${parents} linked`);

  // 5. Programs: inserted once; afterwards the daily program check owns them.
  const progSlugs = new Set((await d.select({ slug: schema.creatorPrograms.slug }).from(schema.creatorPrograms).where(inArray(schema.creatorPrograms.slug, seeds.programs.map((p) => p.slug)))).map((r) => r.slug));
  const progUrls = new Set((await d.select({ url: schema.creatorPrograms.url }).from(schema.creatorPrograms).where(inArray(schema.creatorPrograms.url, seeds.programs.map((p) => p.url)))).map((r) => r.url));
  const toInsert = seeds.programs.filter((p) => !progUrls.has(p.url));
  const slugForProg = assignSlugs(
    toInsert.map((p) => ({ key: p.url, name: p.slug })),
    progSlugs,
  );
  const touchedBrands = new Set<number>();
  let programsNew = 0;
  for (const part of chunks(toInsert, 100)) {
    const values = part.flatMap((p) => {
      const brandId = existing.get(p.brandDomain)?.id;
      if (!brandId) return [];
      touchedBrands.add(brandId);
      const checked = new Date(`${p.verified.at}T00:00:00Z`);
      return [
        {
          brandId,
          slug: slugForProg.get(p.url)!,
          title: p.title,
          url: p.url,
          applyUrl: p.applyUrl,
          kind: p.kind,
          platformHost: p.platformHost,
          payModel: p.payModel,
          payMin: p.payMin,
          payMax: p.payMax,
          commissionPct: p.commissionPct,
          commissionMonths: p.commissionMonths,
          cookieDays: p.cookieDays,
          cpmUsd: p.cpmUsd,
          cpaUsd: p.cpaUsd,
          capPerPostUsd: p.capPerPostUsd,
          minAudience: p.minAudience,
          platforms: p.platforms,
          categories: p.categories,
          contactEmail: p.contactEmail,
          status: p.status,
          reviewState: p.reviewState,
          source: "curated",
          fieldSources: p.fieldSources,
          confidence: p.confidence,
          contentHash: p.contentHash,
          lastCheckedAt: checked,
          lastChangedAt: checked,
          // Spread the first re-check over a day so the daily stage is not hit by all of them at once.
          nextCheckAt: new Date(now.getTime() + Math.floor(Math.random() * DAY)),
        },
      ];
    });
    if (!values.length) continue;
    programsNew += (await d.insert(schema.creatorPrograms).values(values).onConflictDoNothing().returning({ id: schema.creatorPrograms.id })).length;
  }
  // Brand partner page = its program page when none is set.
  for (const p of seeds.programs) {
    const brandId = existing.get(p.brandDomain)?.id;
    if (!brandId) continue;
    await d.update(schema.brands).set({ partnerUrl: p.url }).where(and(eq(schema.brands.id, brandId), isNull(schema.brands.partnerUrl)));
    if (p.contactEmail) await d.update(schema.brands).set({ contactEmail: p.contactEmail }).where(and(eq(schema.brands.id, brandId), isNull(schema.brands.contactEmail)));
  }
  await refreshOpenProgramFlag([...touchedBrands]);
  log(`programs: ${programsNew} new, ${seeds.programs.length - programsNew} already present`);

  // 6. Creators: newsletters / blogs and the hand-verified podcast feeds.
  const nl = await upsertCreators(
    seeds.newsletters.map((n) => ({
      platform: n.platform,
      externalId: `feed:${n.feedUrl}`,
      title: n.title,
      url: n.url,
      feedUrl: n.feedUrl,
      categories: n.categories,
      discoveredVia: "seed",
    })),
  );
  const pc = await upsertCreators(
    seeds.podcasts.map((s) => ({
      platform: "podcast" as const,
      externalId: s.appleId ? `apple:${s.appleId}` : `feed:${s.feedUrl}`,
      title: s.title,
      url: s.url ?? null,
      feedUrl: s.feedUrl,
      categories: s.categories ?? [],
      discoveredVia: "seed",
    })),
  );
  log(`creators: ${nl} newsletters/blogs and ${pc} podcasts new`);
}
