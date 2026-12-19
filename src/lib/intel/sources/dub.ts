/**
 * Dub Program Marketplace (dub.co/marketplace; robots.txt allows everything but /_next/, /draft/, /md/). Dub
 * publishes a Markdown twin of every page: /marketplace/all.md lists every program with its reward line, and
 * /marketplace/{slug}.md carries Website, Categories, Apply and Rewards. Daily: one request for the list, then the
 * detail page of programs that are new or whose reward line changed (≤25 per run). Programs map to the brand of
 * their Website domain; a brand that does not exist yet is created from that domain (the program itself is the
 * public evidence that the company pays creators).
 */
import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { createBrandFromDomain } from "../brands";
import { registrableDomain } from "../domains";
import { insertEvents, type EventInsert } from "../events";
import { sourceEnabled } from "../feedPoll";
import type { Fetcher } from "../fetcher";
import { bump, timeLeft, type StageContext } from "../runs";
import { slugify } from "../text";
import { programEvent, refreshOpenProgramFlag, uniqueProgramSlug } from "./programs";

export const DUB_LIST_URL = "https://dub.co/marketplace/all.md";

export interface DubListItem {
  name: string;
  slug: string;
  mdUrl: string;
  rewards: string;
}

export interface DubDetail {
  name: string;
  website: string | null;
  categories: string[];
  applyUrl: string | null;
  rewards: string[];
}

export interface DubTerms {
  payModel: "rev_share" | "cpa" | "cpl" | "hybrid" | "unknown";
  commissionPct: number | null;
  commissionMonths: number | null;
  cpaUsd: number | null;
  summary: string;
}

/** "- [Granola](https://dub.co/marketplace/granola.md): …. Rewards: Earn $20 per lead; …" */
export function parseDubList(md: string): DubListItem[] {
  const out: DubListItem[] = [];
  for (const m of md.matchAll(/^-\s+\[([^\]]+)\]\((https:\/\/dub\.co\/marketplace\/([a-z0-9-]+)\.md)\):.*?Rewards:\s*(.+)$/gim)) {
    out.push({ name: m[1].trim(), mdUrl: m[2], slug: m[3], rewards: m[4].trim() });
  }
  return out;
}

export function parseDubDetail(md: string): DubDetail {
  const name = /^#\s+(.+?)\s+affiliate program\s*$/im.exec(md)?.[1]?.trim() ?? /^#\s+(.+)$/m.exec(md)?.[1]?.trim() ?? "";
  const website = /^-\s+Website:\s*(https?:\/\/\S+)/im.exec(md)?.[1] ?? null;
  const applyUrl = /^-\s+Apply:\s*(https?:\/\/\S+)/im.exec(md)?.[1] ?? null;
  const catLine = /^-\s+Categories:\s*(.+)$/im.exec(md)?.[1] ?? "";
  const categories = [...catLine.matchAll(/\[([^\]]+)\]/g)].map((m) => m[1]);
  const rewardsBlock = /^##\s+Rewards\s*\n([\s\S]*?)(?:\n##\s|$)/im.exec(md)?.[1] ?? "";
  const rewards = rewardsBlock
    .split("\n")
    .map((l) => l.replace(/^-\s+/, "").trim())
    .filter((l) => /^earn\b/i.test(l));
  return { name, website, categories, applyUrl, rewards };
}

/** Partner rewards only ("New users get 20% off" is a customer discount, not a creator term). */
export function dubTerms(rewards: string[]): DubTerms {
  let commissionPct: number | null = null;
  let commissionMonths: number | null = null;
  let cpaUsd: number | null = null;
  const models = new Set<DubTerms["payModel"]>();
  for (const r of rewards) {
    if (!/^earn\b/i.test(r)) continue;
    const pct = /(\d{1,3}(?:\.\d+)?)%\s*(?:revenue\s+share\s+commission|per\s+sale|commission|of)/i.exec(r) ?? /(\d{1,3}(?:\.\d+)?)%/.exec(r);
    if (pct) {
      commissionPct = Number(pct[1]);
      models.add("rev_share");
      const yr = /for\s+(\d+)\s+years?/i.exec(r);
      const mo = /for\s+(\d+)\s+months?/i.exec(r);
      if (yr) commissionMonths = Number(yr[1]) * 12;
      else if (mo) commissionMonths = Number(mo[1]);
      else if (/for\s+(?:a|1)\s+year/i.test(r)) commissionMonths = 12;
      continue;
    }
    const fixed = /\$\s?([\d,]+(?:\.\d+)?)\s*per\s+(sale|lead|click|signup|sign-up|user)/i.exec(r);
    if (fixed) {
      cpaUsd = Number(fixed[1].replace(/,/g, ""));
      models.add(/sale/i.test(fixed[2]) ? "cpa" : "cpl");
    }
  }
  const list = [...models];
  return { payModel: list.length > 1 ? "hybrid" : list[0] ?? "unknown", commissionPct, commissionMonths, cpaUsd, summary: rewards.filter((r) => /^earn\b/i.test(r)).join("; ").slice(0, 300) };
}

export async function syncDub(ctx: StageContext, f: Fetcher): Promise<void> {
  if (!(await sourceEnabled("dub"))) {
    ctx.stats.disabled = 1;
    return;
  }
  const res = await f.fetch(DUB_LIST_URL, { accept: "text/markdown, text/plain;q=0.9, */*;q=0.5", timeoutMs: 20_000 });
  if (!res.ok || !res.text) {
    ctx.stats.listError = res.status || 1;
    return;
  }
  const list = parseDubList(res.text);
  ctx.stats.listed = list.length;
  if (!list.length) return;
  const urls = list.map((l) => `https://dub.co/marketplace/${l.slug}`);
  const existing = await db().select().from(schema.creatorPrograms).where(inArray(schema.creatorPrograms.url, urls));
  const byUrl = new Map(existing.map((p) => [p.url, p]));
  const events: EventInsert[] = [];
  const touched: number[] = [];
  let details = 0;
  for (const item of list) {
    if (timeLeft(ctx) < 20_000 || details >= 25) break;
    const url = `https://dub.co/marketplace/${item.slug}`;
    const prev = byUrl.get(url);
    const listTerms = dubTerms(item.rewards.split(/;\s*/));
    if (prev && prev.summary === listTerms.summary) {
      await db().update(schema.creatorPrograms).set({ lastCheckedAt: new Date() }).where(eq(schema.creatorPrograms.id, prev.id));
      continue;
    }
    details++;
    const d = await f.fetch(item.mdUrl, { accept: "text/markdown, text/plain;q=0.9, */*;q=0.5", timeoutMs: 20_000 });
    if (!d.ok || !d.text) {
      bump(ctx.stats, "detailErrors");
      continue;
    }
    const detail = parseDubDetail(d.text);
    const terms = dubTerms(detail.rewards.length ? detail.rewards : item.rewards.split(/;\s*/));
    const domain = detail.website ? registrableDomain(detail.website) : null;
    if (!domain) {
      bump(ctx.stats, "noWebsite");
      continue;
    }
    const at = new Date().toISOString();
    const fieldSources = Object.fromEntries(["payModel", "commissionPct", "commissionMonths", "cpaUsd", "applyUrl"].map((k) => [k, { url, at }]));
    if (prev) {
      const before = { payModel: prev.payModel, commissionPct: prev.commissionPct, commissionMonths: prev.commissionMonths, cpaUsd: prev.cpaUsd };
      const after = { payModel: terms.payModel, commissionPct: terms.commissionPct, commissionMonths: terms.commissionMonths, cpaUsd: terms.cpaUsd };
      const fields = Object.keys(after).filter((k) => String((before as Record<string, unknown>)[k]) !== String((after as Record<string, unknown>)[k]));
      await db()
        .update(schema.creatorPrograms)
        .set({ ...after, summary: terms.summary, applyUrl: detail.applyUrl ?? prev.applyUrl, lastCheckedAt: new Date(), ...(fields.length ? { lastChangedAt: new Date(), fieldSources } : {}) })
        .where(eq(schema.creatorPrograms.id, prev.id));
      if (fields.length) {
        await db().insert(schema.programChanges).values({ programId: prev.id, before, after, fields });
        const [b] = await db().select({ name: schema.brands.name, categories: schema.brands.categories, parentId: schema.brands.parentId }).from(schema.brands).where(eq(schema.brands.id, prev.brandId));
        if (b) events.push(programEvent("program_changed", prev, b, { before, after, fields }, { payModel: terms.payModel, cpaUsd: terms.cpaUsd }));
        bump(ctx.stats, "changed");
      }
      touched.push(prev.brandId);
      continue;
    }
    const brand = await createBrandFromDomain(domain, f, detail.name || item.name);
    if (!brand) {
      bump(ctx.stats, "brandRejected");
      continue;
    }
    const slug = await uniqueProgramSlug(`${slugify(brand.slug)}-affiliate-program`);
    const inserted = await db()
      .insert(schema.creatorPrograms)
      .values({
        brandId: brand.id,
        slug,
        title: `${detail.name || item.name} Affiliate Program`,
        url,
        applyUrl: detail.applyUrl,
        kind: "affiliate",
        platformHost: "dub",
        payModel: terms.payModel,
        commissionPct: terms.commissionPct,
        commissionMonths: terms.commissionMonths,
        cpaUsd: terms.cpaUsd,
        categories: brand.categories,
        summary: terms.summary || null,
        status: "open",
        reviewState: "auto",
        source: "dub",
        fieldSources,
        confidence: 85,
        lastCheckedAt: new Date(),
      })
      .onConflictDoNothing()
      .returning();
    if (inserted[0]) {
      bump(ctx.stats, "added");
      events.push(programEvent("program_opened", inserted[0], brand, { marketplace: "dub" }, { payModel: terms.payModel, cpaUsd: terms.cpaUsd }, "listed"));
      touched.push(brand.id);
    }
  }
  // Programs that left the marketplace list are closed (only when the list looks complete).
  if (list.length >= 20) {
    const listed = new Set(urls);
    const open = await db()
      .select()
      .from(schema.creatorPrograms)
      .where(and(eq(schema.creatorPrograms.source, "dub"), eq(schema.creatorPrograms.status, "open")));
    for (const p of open.filter((x) => !listed.has(x.url))) {
      await db().update(schema.creatorPrograms).set({ status: "closed", lastChangedAt: new Date() }).where(eq(schema.creatorPrograms.id, p.id));
      await db().insert(schema.programChanges).values({ programId: p.id, before: { status: "open" }, after: { status: "closed" }, fields: ["status"] });
      const [b] = await db().select({ name: schema.brands.name, categories: schema.brands.categories, parentId: schema.brands.parentId }).from(schema.brands).where(eq(schema.brands.id, p.brandId));
      if (b) events.push(programEvent("program_closed", p, b, { reason: "removed from the Dub marketplace" }, undefined, "delisted"));
      touched.push(p.brandId);
      bump(ctx.stats, "closed");
    }
  }
  ctx.stats.events = await insertEvents(events);
  await refreshOpenProgramFlag([...new Set(touched)]);
}
