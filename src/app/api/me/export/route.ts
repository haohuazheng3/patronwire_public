import { and, eq } from "drizzle-orm";
import { sessionUser, unauthorized } from "@/lib/auth";
import { db, schema } from "@/lib/db";
import { env } from "@/lib/env";
import { getEntitlements } from "@/lib/entitlements";
import { PLANS } from "@/lib/plans";
import { rateLimit } from "@/lib/rate-limit";
import { getBrandIndex, getCategory, getPrograms } from "@/lib/public/data";
import { badRequest, json, limitReached, NO_STORE, serverError, tooMany } from "@/lib/alerts/http";
import { brandsCsv, exportFilename, parseExportList, programUrls, rowsFromCards, rowsFromFollows, type ExportBrand, type ExportList } from "@/lib/alerts/exportCsv";
import { meterExport } from "@/lib/alerts/exportUsage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const f = schema.follows;
const b = schema.brands;
/** More than any plan's follow limit. */
const MAX_FOLLOWS = 600;

const unavailable = () => json({ error: "unavailable", detail: "The brand directory isn't available right now. Try again in a few minutes." }, 503);

/**
 * The brands of one list, or null when the public snapshot it needs is missing. Everything but the member's own
 * follows (which brands, their names and websites) is read from the public read model in the object store: an export
 * holds what a public brand page shows, nothing fresher and nothing from the database's sponsorship tables.
 */
async function load(userId: string, list: ExportList): Promise<ExportBrand[] | null> {
  if (list.list === "category") {
    const [snap, programs] = await Promise.all([getCategory(list.category), getPrograms()]);
    return snap ? rowsFromCards(snap.brands, programUrls(programs?.programs ?? [])) : null;
  }
  const follows = await db()
    .select({ slug: b.slug, name: b.name, domain: b.domain })
    .from(f)
    .innerJoin(b, eq(b.id, f.targetId))
    .where(and(eq(f.userId, userId), eq(f.targetType, "brand"), eq(b.hidden, false)))
    .orderBy(f.createdAt)
    .limit(MAX_FOLLOWS);
  if (follows.length === 0) return [];
  const [index, programs] = await Promise.all([getBrandIndex(), getPrograms()]);
  return index ? rowsFromFollows(follows, index.brands, programUrls(programs?.programs ?? [])) : null;
}

/**
 * A brand list as a CSV file. `?list=following`: the brands the member follows. `?list=category&category=<slug>`: a
 * niche's brand directory, as its public page lists it.
 * 401 signed out (before any query); 400 unknown list or nothing to export; 402 {error:"limit", limit, used, plan,
 * feature:"exports"} when the plan has no exports or the month's are used; 503 when the public snapshot is missing.
 * An export is counted only once its file is ready (exportUsage.ts), so a failed one costs nothing.
 */
export async function GET(req: Request) {
  const u = await sessionUser();
  if (!u) return unauthorized();
  const list = parseExportList(new URL(req.url).searchParams);
  if (!list) return badRequest("list: following, or category with a known category");
  try {
    const ent = await getEntitlements(u.id);
    const limit = PLANS[ent.plan].limits.exportsPerMonth;
    if (limit <= 0) return limitReached(0, 0, ent.plan, "exports");
    if (!(await rateLimit(`export:${u.id}`, 30, 3_600_000))) return tooMany();
    const brands = await load(u.id, list);
    if (!brands) return unavailable();
    if (brands.length === 0) return badRequest(list.list === "following" ? "you don't follow any brands yet" : "there are no brands in this niche yet");
    const now = new Date();
    const csv = brandsCsv(brands, { site: env.siteUrl(), youtubeInSnapshots: env.ytDerivedPublic() });
    const meter = await meterExport(u.id, list, limit, now);
    if (!meter.ok) return limitReached(limit, meter.used, ent.plan, "exports");
    return new Response(csv, {
      headers: {
        ...NO_STORE,
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="${exportFilename(list, now)}"`,
        "x-content-type-options": "nosniff",
        "x-exports-used": String(meter.used),
        "x-exports-limit": String(limit),
      },
    });
  } catch (e) {
    return serverError("api/me/export GET", e);
  }
}
