/**
 * Admin mutations. Each one is idempotent (setting a state twice is harmless), touches one or two rows by key, and
 * leaves a line in ops_log ("admin: …", who did it) so the Logs panel doubles as an audit trail. Public pages read
 * the object-store snapshot, so review decisions show on the site after the next hourly publish. Each one checks the
 * admin session itself first (assertAdmin), not only the route that calls it.
 */
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { env } from "@/lib/env";
import { logOps } from "@/lib/ops";
import { actor, assertAdmin, type AdminWho } from "./guard";
import { rearmErrorAlert } from "./errorAlerts";
import { deleteUserData } from "./deleteUser";
import { ownPageTarget, type CandidateAction, type MessageAction } from "./schemas";
import type { z } from "zod";
import type { ErrorActionSchema, ProgramActionSchema, SourceUpdateSchema, SponsorshipActionSchema, UserActionSchema } from "./schemas";

const s = schema;

export class AdminError extends Error {
  constructor(public status: number, public code: string, message?: string) {
    super(message ?? code);
  }
}

async function audit(who: AdminWho, message: string, data: Record<string, unknown>) {
  await logOps("web", "info", `admin: ${message}`, { by: actor(who), ...data });
}

export async function errorAction(a: z.infer<typeof ErrorActionSchema>, who: AdminWho) {
  await assertAdmin();
  const rows = await db()
    .update(s.errorGroups)
    .set({ resolvedAt: a.action === "resolve" ? new Date() : null })
    .where(eq(s.errorGroups.fingerprint, a.fingerprint))
    .returning({ fingerprint: s.errorGroups.fingerprint, message: s.errorGroups.message });
  if (!rows.length) throw new AdminError(404, "not_found", "no such error group");
  // A resolved group that happens again is worth a new email to the owner (lib/admin/errorAlerts.ts).
  if (a.action === "resolve") await rearmErrorAlert(a.fingerprint);
  await audit(who, `${a.action} error ${a.fingerprint}`, { message: rows[0].message.slice(0, 120) });
  return { fingerprint: a.fingerprint, resolved: a.action === "resolve" };
}

export async function candidateAction(a: CandidateAction, who: AdminWho) {
  await assertAdmin();
  const [cand] = await db().select().from(s.domainCandidates).where(eq(s.domainCandidates.domain, a.domain)).limit(1);
  if (!cand) throw new AdminError(404, "not_found", "no such candidate");
  if (a.action !== "promote") {
    const status = a.action === "pending" ? "pending" : a.action === "infra" ? "infra" : "rejected";
    await db().update(s.domainCandidates).set({ status }).where(eq(s.domainCandidates.domain, a.domain));
    await audit(who, `candidate ${a.domain} → ${status}`, { domain: a.domain });
    return { domain: a.domain, status };
  }
  // The domain may already be a brand (promoted earlier, or seeded since): just close the candidate.
  const [byDomain] = await db().select({ id: s.brands.id, slug: s.brands.slug }).from(s.brands).where(eq(s.brands.domain, a.domain)).limit(1);
  if (byDomain) {
    await db().update(s.domainCandidates).set({ status: "promoted" }).where(eq(s.domainCandidates.domain, a.domain));
    await audit(who, `candidate ${a.domain} already a brand`, { brand: byDomain.slug });
    return { domain: a.domain, status: "promoted", brand: byDomain.slug, existed: true };
  }
  const [bySlug] = await db().select({ domain: s.brands.domain }).from(s.brands).where(eq(s.brands.slug, a.slug)).limit(1);
  if (bySlug) throw new AdminError(409, "slug_taken", `slug "${a.slug}" belongs to ${bySlug.domain}`);
  const inserted = await db()
    .insert(s.brands)
    .values({
      slug: a.slug,
      name: a.name,
      domain: a.domain,
      website: `https://${a.domain}`,
      categories: a.categories,
      reviewed: true,
      firstSeenAt: cand.firstSeenAt,
      lastSeenAt: cand.lastSeenAt,
    })
    .onConflictDoNothing()
    .returning({ id: s.brands.id, slug: s.brands.slug });
  if (!inserted.length) throw new AdminError(409, "conflict", "a brand with this domain or slug was created meanwhile");
  await db().update(s.domainCandidates).set({ status: "promoted" }).where(eq(s.domainCandidates.domain, a.domain));
  await audit(who, `promoted ${a.domain} to brand ${a.slug}`, { domain: a.domain, slug: a.slug, name: a.name, categories: a.categories });
  return { domain: a.domain, status: "promoted", brand: inserted[0].slug, existed: false };
}

export async function programAction(a: z.infer<typeof ProgramActionSchema>, who: AdminWho) {
  await assertAdmin();
  const reviewState = a.action === "approve" ? "verified" : "rejected";
  const rows = await db()
    .update(s.creatorPrograms)
    .set({ reviewState })
    .where(eq(s.creatorPrograms.id, a.id))
    .returning({ id: s.creatorPrograms.id, title: s.creatorPrograms.title });
  if (!rows.length) throw new AdminError(404, "not_found", "no such program");
  await audit(who, `program ${a.id} → ${reviewState}`, { title: rows[0].title });
  return { id: a.id, reviewState };
}

export async function sponsorshipAction(a: z.infer<typeof SponsorshipActionSchema>, who: AdminWho) {
  await assertAdmin();
  const set = a.action === "confirm" ? { status: "active", hidden: false } : { status: "retracted", hidden: true };
  const rows = await db().update(s.sponsorships).set(set).where(eq(s.sponsorships.id, a.id)).returning({ id: s.sponsorships.id });
  if (!rows.length) throw new AdminError(404, "not_found", "no such sponsorship");
  await audit(who, `sponsorship ${a.id} → ${a.action === "confirm" ? "confirmed" : "hidden"}`, { id: a.id });
  return { id: a.id, ...set };
}

export async function sourceUpdate(a: z.infer<typeof SourceUpdateSchema>, who: AdminWho) {
  await assertAdmin();
  const set: Partial<typeof s.sources.$inferInsert> = { reviewedAt: new Date() };
  if (a.enabled !== undefined) set.enabled = a.enabled;
  if (a.tosStatus !== undefined) set.tosStatus = a.tosStatus;
  if (a.notes !== undefined) set.notes = a.notes?.trim() ? a.notes.trim() : null;
  const rows = await db().update(s.sources).set(set).where(eq(s.sources.key, a.key)).returning();
  if (!rows.length) throw new AdminError(404, "not_found", "no such source");
  await logOps("web", a.enabled === false ? "warn" : "info", `admin: source ${a.key} updated`, {
    by: actor(who),
    ...(a.enabled !== undefined ? { enabled: a.enabled } : {}),
    ...(a.tosStatus !== undefined ? { tosStatus: a.tosStatus } : {}),
    ...(a.notes !== undefined ? { notes: "changed" } : {}),
  });
  return { key: a.key, enabled: rows[0].enabled, tosStatus: rows[0].tosStatus, notes: rows[0].notes };
}

const DAY = 86_400_000;

const DELETE_REFUSALS = { not_found: 404, email_mismatch: 422, admin_account: 409, "has live subscription": 409, identity_failed: 502 } as const;

export async function userAction(a: z.infer<typeof UserActionSchema>, who: AdminWho) {
  await assertAdmin();
  if (a.action === "delete") {
    const r = await deleteUserData(a.userId, { confirmEmail: a.confirm });
    if (!r.ok) {
      // Stripe may already have been changed before the refusal: that belongs in the audit trail too.
      if (r.subscriptionsEnded.length) await audit(who, `account deletion stopped (${r.reason}) for ${a.userId}`, { userId: a.userId, subscriptionsEnded: r.subscriptionsEnded });
      throw new AdminError(DELETE_REFUSALS[r.reason], r.reason.replace(/ /g, "_"), `${r.reason}: ${r.detail}`);
    }
    // The id only: the audit line must not keep the email of an account that was just erased.
    await audit(who, `deleted account ${r.userId}`, { userId: r.userId, rows: r.deleted, identity: r.identity, subscriptionsEnded: r.subscriptionsEnded });
    return { userId: r.userId, deleted: true, rows: r.deleted, identity: r.identity, subscriptionsEnded: r.subscriptionsEnded, notes: r.notes };
  }
  const [u] = await db().select({ id: s.users.id, email: s.users.email, trialEndsAt: s.users.trialEndsAt }).from(s.users).where(eq(s.users.id, a.userId)).limit(1);
  if (!u) throw new AdminError(404, "not_found", "no such user");
  const now = Date.now();
  let until: Date;
  if (a.action === "comp") {
    // Extends a running comp / trial rather than shortening it.
    const base = Math.max(now, u.trialEndsAt?.getTime() ?? 0);
    until = new Date(base + a.days * DAY);
  } else {
    until = new Date(now);
  }
  // A comp gets its own "Pro ends tomorrow" notice (lib/alerts/trial.ts sends it only while trialNoticeAt is null),
  // even if the member already had the reverse-trial one.
  await db()
    .update(s.users)
    .set(a.action === "comp" ? { trialEndsAt: until, trialNoticeAt: null } : { trialEndsAt: until })
    .where(eq(s.users.id, a.userId));
  await audit(who, a.action === "comp" ? `comped Pro ${a.days} d to ${u.email}` : `ended comp for ${u.email}`, { userId: u.id, until: until.toISOString() });
  return { userId: u.id, trialEndsAt: until.toISOString() };
}

export async function messageAction(a: MessageAction, who: AdminWho) {
  await assertAdmin();
  const now = new Date();
  if (a.kind === "contact") {
    const handledAt = a.action === "handle" ? now : null;
    const rows = await db().update(s.contactMessages).set({ handledAt }).where(eq(s.contactMessages.id, a.id)).returning({ id: s.contactMessages.id });
    if (!rows.length) throw new AdminError(404, "not_found", "no such message");
    await audit(who, `contact message ${a.id} ${a.action === "handle" ? "handled" : "reopened"}`, { id: a.id });
    return { id: a.id, handledAt: handledAt?.toISOString() ?? null };
  }
  const [req] = await db().select().from(s.optOuts).where(eq(s.optOuts.id, a.id)).limit(1);
  if (!req) throw new AdminError(404, "not_found", "no such request");
  if (a.action === "reopen") {
    await db().update(s.optOuts).set({ processedAt: null, outcome: null }).where(eq(s.optOuts.id, a.id));
    await audit(who, `opt-out ${a.id} reopened`, { id: a.id });
    return { id: a.id, processedAt: null, outcome: null };
  }
  let outcome = a.action === "handle" ? a.outcome?.trim() || "handled" : "";
  if (a.action === "hide_target") {
    const target = ownPageTarget(req.url, new URL(env.siteUrl()).hostname);
    if (!target) throw new AdminError(422, "not_our_page", "the URL is not a PatronWire /creators/ or /brands/ page — handle it by hand");
    const rows =
      target.type === "creator"
        ? await db().update(s.creators).set({ hidden: true, tracked: false, updatedAt: now }).where(eq(s.creators.slug, target.slug)).returning({ id: s.creators.id })
        : await db().update(s.brands).set({ hidden: true, updatedAt: now }).where(eq(s.brands.slug, target.slug)).returning({ id: s.brands.id });
    if (!rows.length) throw new AdminError(404, "not_found", `no ${target.type} with slug "${target.slug}"`);
    outcome = `hid ${target.type} ${target.slug}`;
  }
  await db()
    .update(s.optOuts)
    .set({ processedAt: now, outcome: outcome.slice(0, 200) })
    .where(eq(s.optOuts.id, a.id));
  await audit(who, `opt-out ${a.id} processed: ${outcome}`, { id: a.id, url: req.url.slice(0, 200) });
  return { id: a.id, processedAt: now.toISOString(), outcome };
}
