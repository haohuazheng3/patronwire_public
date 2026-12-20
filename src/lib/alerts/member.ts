/**
 * What a signed-in member sees: inbox pages, rules, follows, deals, outlets, devices, settings and plan, as the JSON
 * shapes in ./types.ts. Server only; every query is scoped to the member's own user id.
 */
import { and, count, desc, eq, inArray, isNotNull, isNull, lt, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getUsage, type Entitlements } from "@/lib/entitlements";
import { PLANS, type Cadence, type PlanId } from "@/lib/plans";
import { PLATFORM_NAME } from "@/lib/intel/taxonomy";
import { deviceLabel } from "@/lib/push/platform";
import { endpointHash } from "@/lib/push/policy";
import { loadEventViews } from "./events";
import { kindName, lockedForPlan } from "./policy";
import { effectiveIds, readFilters } from "./rules";
import {
  DEAL_STAGES, DELIVERABLES, finiteOrNull,
  type DashboardData, type DealStage, type DealView, type Deliverable, type DeviceView, type FollowView, type InboxFilter,
  type InboxItem, type InboxPage, type MatchState, type PlanView, type ProfileView, type RuleView, type RuleWebhookView, type SettingsView, type UsageView,
} from "./types";
import { checkWebhookUrl, maskWebhookUrl, webhookProviderId } from "./webhook";

const { matches: m, intelEvents: e, alertRules: r, follows: f, brands: b, creators: c, deals: dl, profiles: pr, pushSubscriptions: ps, users: u, notifications: n } = schema;

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
const asCadence = (s: string): Cadence => (s === "daily" || s === "weekly" ? s : "instant");

export const INBOX_PAGE = 30;

export async function loadInbox(userId: string, ent: Pick<Entitlements, "plan">, opts: { filter?: InboxFilter; cursor?: number | null; kind?: string | null; limit?: number } = {}): Promise<InboxPage> {
  const d = db();
  const limit = Math.min(Math.max(opts.limit ?? INBOX_PAGE, 1), 100);
  const filter = opts.filter ?? "all";
  const where = [eq(m.userId, userId)];
  if (filter === "all") where.push(isNull(m.dismissedAt));
  if (filter === "unseen") where.push(isNull(m.seenAt), isNull(m.dismissedAt));
  if (filter === "saved") where.push(isNotNull(m.savedAt), isNull(m.dismissedAt));
  if (filter === "dismissed") where.push(isNotNull(m.dismissedAt));
  if (opts.cursor) where.push(lt(m.id, opts.cursor));
  if (opts.kind) where.push(eq(e.kind, opts.kind));
  const [rows, [unseen]] = await Promise.all([
    d
      .select({
        id: m.id, eventId: m.eventId, reason: m.reason, mode: m.mode, state: m.state, viaFollow: m.viaFollow, createdAt: m.createdAt,
        seenAt: m.seenAt, savedAt: m.savedAt, dismissedAt: m.dismissedAt, kind: e.kind,
      })
      .from(m)
      .innerJoin(e, eq(e.id, m.eventId))
      .where(and(...where))
      .orderBy(desc(m.id))
      .limit(limit + 1),
    d.select({ n: count() }).from(m).where(and(eq(m.userId, userId), isNull(m.seenAt), isNull(m.dismissedAt))),
  ]);
  const page = rows.slice(0, limit);
  const now = new Date();
  const locks = new Map(page.map((x) => [x.id, lockedForPlan(ent.plan, x, now)]));
  const views = await loadEventViews(page.filter((x) => !locks.get(x.id)!.locked).map((x) => x.eventId));
  const items: InboxItem[] = page.map((x) => {
    const lock = locks.get(x.id)!;
    return {
      id: x.id,
      kind: x.kind,
      kindName: kindName(x.kind),
      reason: lock.locked ? "Matches one of your rules or follows" : x.reason,
      mode: asCadence(x.mode),
      state: x.state as MatchState,
      viaFollow: x.viaFollow,
      createdAt: x.createdAt.toISOString(),
      seenAt: iso(x.seenAt),
      savedAt: iso(x.savedAt),
      dismissedAt: iso(x.dismissedAt),
      locked: lock.locked,
      unlocksAt: iso(lock.unlocksAt),
      event: lock.locked ? null : views.get(x.eventId) ?? null,
    };
  });
  return { items, nextCursor: rows.length > limit ? page[page.length - 1].id : null, unseen: Number(unseen?.n ?? 0) };
}

/** A rule's webhook for the dashboard, or null when it has none (the channel off, or no URL). */
export function ruleWebhookView(row: { webhookUrl: string | null; channels: string[] }, plan: PlanId, last: RuleWebhookView["last"]): RuleWebhookView | null {
  if (!row.webhookUrl || !row.channels.includes("webhook")) return null;
  const check = checkWebhookUrl(row.webhookUrl);
  return { ...maskWebhookUrl(row.webhookUrl), kind: check.ok ? check.kind : "generic", active: PLANS[plan].limits.webhooks, last };
}

export async function loadRules(userId: string, ent: Pick<Entitlements, "plan">): Promise<RuleView[]> {
  const d = db();
  const rows = await d.select().from(r).where(and(eq(r.userId, userId), eq(r.active, true))).orderBy(r.createdAt, r.id);
  const eff = effectiveIds(rows.filter((x) => !x.paused), PLANS[ent.plan].limits.rules);
  // The latest delivery per webhook: read only for a member who has one.
  const hooked = rows.filter((x) => x.webhookUrl && x.channels.includes("webhook"));
  const lastRows = hooked.length
    ? await d
        .selectDistinctOn([n.providerId], { providerId: n.providerId, status: n.status, error: n.error, createdAt: n.createdAt })
        .from(n)
        .where(and(eq(n.userId, userId), eq(n.channel, "webhook"), inArray(n.providerId, hooked.map((x) => webhookProviderId(x.id)))))
        .orderBy(n.providerId, desc(n.createdAt))
    : [];
  const last = new Map(lastRows.map((x) => [x.providerId, { status: (x.status === "sent" || x.status === "skipped" ? x.status : "failed") as "sent" | "failed" | "skipped", at: x.createdAt.toISOString(), error: x.error }]));
  return rows.map((x) => ({
    id: x.id,
    name: x.name,
    filters: readFilters(x.filters),
    cadence: asCadence(x.cadence),
    paused: x.paused,
    effective: !x.paused && eff.has(x.id),
    lastMatchedAt: iso(x.lastMatchedAt),
    createdAt: x.createdAt.toISOString(),
    webhook: ruleWebhookView(x, ent.plan, last.get(webhookProviderId(x.id)) ?? null),
  }));
}

export async function loadFollows(userId: string, ent: Pick<Entitlements, "plan">): Promise<FollowView[]> {
  const d = db();
  const rows = await d.select().from(f).where(eq(f.userId, userId)).orderBy(f.createdAt);
  const bIds = rows.filter((x) => x.targetType === "brand").map((x) => x.targetId);
  const cIds = rows.filter((x) => x.targetType === "creator").map((x) => x.targetId);
  const [bs, cs] = await Promise.all([
    bIds.length ? d.select({ id: b.id, slug: b.slug, name: b.name, domain: b.domain, hidden: b.hidden }).from(b).where(inArray(b.id, bIds)) : Promise.resolve([]),
    cIds.length ? d.select({ id: c.id, slug: c.slug, title: c.title, platform: c.platform, hidden: c.hidden }).from(c).where(inArray(c.id, cIds)) : Promise.resolve([]),
  ]);
  const bMap = new Map(bs.map((x) => [x.id, x]));
  const cMap = new Map(cs.map((x) => [x.id, x]));
  const limits = PLANS[ent.plan].limits;
  const keyed = rows.map((x) => ({ ...x, id: `${x.targetType}:${x.targetId}` }));
  const effB = effectiveIds(keyed.filter((x) => x.targetType === "brand"), limits.brandFollows);
  const effC = effectiveIds(keyed.filter((x) => x.targetType === "creator"), limits.creatorFollows);
  const out: FollowView[] = [];
  for (const x of keyed) {
    if (x.targetType === "brand") {
      const t = bMap.get(x.targetId);
      if (!t) continue;
      // A brand taken off PatronWire still counts against the limit: listed so it can be unfollowed.
      out.push({ targetType: "brand", id: t.id, slug: t.slug, name: t.hidden ? "Removed brand" : t.name, sub: t.hidden ? "No longer listed on PatronWire" : t.domain, effective: !t.hidden && effB.has(x.id), removed: t.hidden, createdAt: x.createdAt.toISOString() });
    } else if (x.targetType === "creator") {
      const t = cMap.get(x.targetId);
      if (!t) continue;
      out.push({ targetType: "creator", id: t.id, slug: t.slug, name: t.hidden ? "Removed creator" : t.title, sub: t.hidden ? "No longer listed on PatronWire" : PLATFORM_NAME[t.platform] ?? t.platform, effective: !t.hidden && effC.has(x.id), removed: t.hidden, createdAt: x.createdAt.toISOString() });
    }
  }
  return out;
}

export function toDealView(x: typeof dl.$inferSelect, brandSlug: string | null = null): DealView {
  return {
    id: x.id,
    brandId: x.brandId,
    brandName: x.brandName,
    brandSlug,
    stage: (DEAL_STAGES as readonly string[]).includes(x.stage) ? (x.stage as DealStage) : "to_contact",
    amountCents: x.amountCents,
    currency: x.currency,
    deliverable: x.deliverable && (DELIVERABLES as readonly string[]).includes(x.deliverable) ? (x.deliverable as Deliverable) : null,
    platform: x.platform,
    contactUrl: x.contactUrl,
    notes: x.notes,
    matchId: x.matchId,
    contactedAt: iso(x.contactedAt),
    closedAt: iso(x.closedAt),
    createdAt: x.createdAt.toISOString(),
    updatedAt: x.updatedAt.toISOString(),
  };
}

export async function loadDeals(userId: string): Promise<DealView[]> {
  const d = db();
  const rows = await d.select().from(dl).where(eq(dl.userId, userId)).orderBy(desc(dl.updatedAt)).limit(500);
  const ids = [...new Set(rows.map((x) => x.brandId).filter((x): x is number => x != null))];
  const slugs = ids.length ? await d.select({ id: b.id, slug: b.slug, hidden: b.hidden }).from(b).where(inArray(b.id, ids)) : [];
  const slugMap = new Map(slugs.filter((x) => !x.hidden).map((x) => [x.id, x.slug]));
  return rows.map((x) => toDealView(x, x.brandId != null ? slugMap.get(x.brandId) ?? null : null));
}

export function toProfileView(x: typeof pr.$inferSelect): ProfileView {
  return { id: x.id, platform: x.platform, url: x.url, name: x.name, audience: x.audience, audienceBand: x.audienceBand, categories: x.categories ?? [] };
}

export async function loadProfiles(userId: string): Promise<ProfileView[]> {
  const rows = await db().select().from(pr).where(eq(pr.userId, userId)).orderBy(pr.createdAt);
  return rows.map(toProfileView);
}

export function toDeviceView(x: typeof ps.$inferSelect): DeviceView {
  return {
    id: x.id,
    endpointHash: endpointHash(x.endpoint),
    platform: x.platform,
    standalone: x.standalone,
    label: deviceLabel(x),
    createdAt: x.createdAt.toISOString(),
    lastSentAt: iso(x.lastSentAt),
    lastDeliveredAt: iso(x.lastDeliveredAt),
    disabledAt: iso(x.disabledAt),
    lastError: x.disabledAt ? x.lastError?.slice(0, 160) ?? null : null,
  };
}

/** Enabled devices, plus the ones switched off in the last 30 days (so the member sees why alerts stopped). */
export async function loadDevices(userId: string): Promise<DeviceView[]> {
  const rows = await db()
    .select()
    .from(ps)
    .where(and(eq(ps.userId, userId), sql`(${ps.disabledAt} is null or ${ps.disabledAt} > now() - interval '30 days')`))
    .orderBy(desc(ps.createdAt))
    .limit(30);
  return rows.map(toDeviceView);
}

export async function loadSettings(userId: string, email: string): Promise<SettingsView & { trialEndsAt: Date | null }> {
  const [row] = await db().select().from(u).where(eq(u.id, userId)).limit(1);
  return {
    email: row?.email || email,
    digestHour: row?.digestHour ?? 8,
    timezone: row?.timezone ?? "America/New_York",
    quietStart: row?.quietStart ?? 22,
    quietEnd: row?.quietEnd ?? 8,
    emailWithPush: row?.emailWithPush ?? false,
    emailOptOut: row?.emailOptOut ?? false,
    onboardedAt: iso(row?.onboardedAt),
    trialEndsAt: row?.trialEndsAt ?? null,
  };
}

export async function loadUsage(userId: string): Promise<UsageView> {
  const d = db();
  const [[rules], followRows, [deals], [outlets], exports] = await Promise.all([
    d.select({ n: count() }).from(r).where(and(eq(r.userId, userId), eq(r.active, true))),
    d.select({ t: f.targetType, n: count() }).from(f).where(eq(f.userId, userId)).groupBy(f.targetType),
    d.select({ n: count() }).from(dl).where(eq(dl.userId, userId)),
    d.select({ n: count() }).from(pr).where(eq(pr.userId, userId)),
    getUsage(userId, "exports"),
  ]);
  return {
    rules: Number(rules?.n ?? 0),
    brandFollows: Number(followRows.find((x) => x.t === "brand")?.n ?? 0),
    creatorFollows: Number(followRows.find((x) => x.t === "creator")?.n ?? 0),
    deals: Number(deals?.n ?? 0),
    outlets: Number(outlets?.n ?? 0),
    exports,
  };
}

export function planView(ent: Entitlements, usage: UsageView, trialEndsAt: Date | null): PlanView {
  const l = PLANS[ent.plan].limits;
  const trialActive = trialEndsAt && trialEndsAt.getTime() > Date.now() ? trialEndsAt : null;
  return {
    id: ent.plan,
    name: PLANS[ent.plan].name,
    interval: ent.interval,
    status: ent.status,
    currentPeriodEnd: iso(ent.currentPeriodEnd),
    cancelAtPeriodEnd: ent.cancelAtPeriodEnd,
    trialEndsAt: iso(trialActive),
    limits: {
      rules: finiteOrNull(l.rules), brandFollows: finiteOrNull(l.brandFollows), creatorFollows: finiteOrNull(l.creatorFollows), outlets: finiteOrNull(l.outlets), deals: finiteOrNull(l.deals),
      exports: l.exportsPerMonth, webhooks: l.webhooks,
    },
    usage,
  };
}

export async function loadDashboard(userId: string, email: string, ent: Entitlements): Promise<DashboardData> {
  const [settings, usage, rules, follows, deals, profiles, devices, inbox] = await Promise.all([
    loadSettings(userId, email),
    loadUsage(userId),
    loadRules(userId, ent),
    loadFollows(userId, ent),
    loadDeals(userId),
    loadProfiles(userId),
    loadDevices(userId),
    loadInbox(userId, ent),
  ]);
  const { trialEndsAt, ...s } = settings;
  return { settings: s, plan: planView(ent, usage, trialEndsAt), rules, follows, deals, profiles, devices, inbox };
}
