/**
 * TRIAL NOTICE: about a day before the reverse trial (or complimentary Pro) ends, one email to members without a
 * paid plan. Claimed by a conditional update of users.trial_notice_at first (so two cycles never send it twice) and
 * released again if the send fails. A release that fails is filed on its own (writeback.ts): the member then gets no
 * notice, which must not pass for a mail error.
 */
import { and, eq, gt, isNull, lte } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { env } from "@/lib/env";
import { errorMessage, recordError } from "@/lib/errors";
import { sendEmail } from "@/lib/mail/send";
import { trialEndingEmail } from "@/lib/mail/templates/trialEnding";
import { entitlementsFor, type EntitlementCache } from "./match";
import { unsubscribeLinks } from "./unsubscribe";
import { writeBack } from "./writeback";

const { users: u } = schema;
const NOTICE_BEFORE_MS = 24 * 3600 * 1000;
/** Longer than the 7-day reverse trial: Pro granted by hand. */
const TRIAL_MAX_MS = 8 * 86_400_000;

export interface TrialStats { sent: number; skipped: number; errors: number }

export async function sendTrialNotices(opts: { deadline: number; cache: EntitlementCache; now?: Date }): Promise<TrialStats> {
  const now = opts.now ?? new Date();
  const stats: TrialStats = { sent: 0, skipped: 0, errors: 0 };
  const d = db();
  const due = await d
    .select({ id: u.id, email: u.email, trialEndsAt: u.trialEndsAt, createdAt: u.createdAt, emailOptOut: u.emailOptOut })
    .from(u)
    .where(and(isNull(u.trialNoticeAt), gt(u.trialEndsAt, now), lte(u.trialEndsAt, new Date(now.getTime() + NOTICE_BEFORE_MS))))
    .limit(500);
  for (const user of due) {
    if (Date.now() > opts.deadline) break;
    try {
      // Claim first: only one cycle gets to send.
      const [claimed] = await d.update(u).set({ trialNoticeAt: now }).where(and(eq(u.id, user.id), isNull(u.trialNoticeAt))).returning({ id: u.id });
      if (!claimed) continue;
      const ent = await entitlementsFor(opts.cache, user.id);
      if (ent.subscriptionId || user.emailOptOut || !user.email || !user.trialEndsAt) {
        stats.skipped++; // a paying or opted-out member: the claim stays, nothing to send
        continue;
      }
      const site = env.siteUrl();
      const unsub = unsubscribeLinks(user.id, site);
      try {
        await sendEmail(trialEndingEmail({
          to: user.email,
          endsAt: user.trialEndsAt,
          isTrial: user.trialEndsAt.getTime() - user.createdAt.getTime() <= TRIAL_MAX_MS,
          site,
          manageUrl: `${site}/dashboard?tab=plan`,
          unsubscribeUrl: unsub.url,
          unsubscribeHeaders: unsub.headers,
        }));
        stats.sent++;
      } catch (e) {
        // Not sent: the claim goes back so the next cycle tries again. Retried and filed by itself, so a failure here
        // neither hides the mail error thrown below nor goes unnoticed.
        await writeBack("trial notice not sent and its claim not released", () => d.update(u).set({ trialNoticeAt: null }).where(eq(u.id, user.id)), { route: "alerts/trial", sample: { userId: user.id } });
        throw e;
      }
    } catch (e) {
      stats.errors++;
      await recordError("cron", `trial notice failed: ${errorMessage(e)}`, { userId: user.id }, { route: "alerts/trial" });
    }
  }
  return stats;
}
