import { eq } from "drizzle-orm";
import { z } from "zod";
import { ensureUser, sessionUser, unauthorized } from "@/lib/auth";
import { db, schema } from "@/lib/db";
import { getEntitlements } from "@/lib/entitlements";
import { badRequest, json, readJson, serverError, zodDetail } from "@/lib/alerts/http";
import { loadSettings, loadUsage, planView } from "@/lib/alerts/member";
import { isValidTimeZone } from "@/lib/alerts/time";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The member's plan (limits, usage, trial) and alert settings. */
export async function GET() {
  const u = await sessionUser();
  if (!u) return unauthorized();
  try {
    await ensureUser();
    const [ent, settings, usage] = await Promise.all([getEntitlements(u.id), loadSettings(u.id, u.email), loadUsage(u.id)]);
    const { trialEndsAt, ...s } = settings;
    return json({ plan: planView(ent, usage, trialEndsAt), settings: s });
  } catch (e) {
    return serverError("api/me GET", e);
  }
}

const Hour = z.number().int().min(0).max(23);
const Patch = z
  .object({
    digestHour: Hour,
    timezone: z.string().max(64).refine(isValidTimeZone, "unknown time zone"),
    quietStart: Hour,
    quietEnd: Hour,
    emailWithPush: z.boolean(),
    /** false = resubscribe to alert emails (true is the same as the one-click unsubscribe). */
    emailOptOut: z.boolean(),
  })
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, "nothing to change");

/** Change alert settings. Body: any of digestHour, timezone, quietStart, quietEnd, emailWithPush, emailOptOut. */
export async function PATCH(req: Request) {
  const u = await ensureUser();
  if (!u) return unauthorized();
  const parsed = Patch.safeParse(await readJson(req, 4_000));
  if (!parsed.success) return badRequest(zodDetail(parsed.error));
  try {
    await db().update(schema.users).set(parsed.data).where(eq(schema.users.id, u.id));
    const { trialEndsAt, ...settings } = await loadSettings(u.id, u.email);
    void trialEndsAt;
    return json({ ok: true, settings });
  } catch (e) {
    return serverError("api/me PATCH", e);
  }
}
