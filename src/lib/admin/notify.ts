/**
 * Owner emails that lib/mail/send.ts notifyOwner cannot express, sent through sendEmail itself. Neither ever throws.
 *
 * notifyOwnerWithReply carries a reply address (contact messages, removal requests): pressing Reply in the owner's
 * mail answers the sender directly. The message is already stored, and /admin/messages shows it either way.
 * Deliberately no automatic acknowledgement to the address typed into a public form: that would let anyone make
 * patronwire.com email any address (a spam relay with our domain's reputation).
 *
 * notifyOwnerSent says whether the notice went out, for callers that must not mark something as told when it was not
 * (error alerts, lib/admin/errorAlerts.ts).
 */
import { env } from "@/lib/env";
import { sendEmail } from "@/lib/mail/send";

export async function notifyOwnerWithReply(subject: string, text: string, replyTo: string, kind: string): Promise<boolean> {
  const to = env.ownerEmail();
  if (!to || !env.resendKey()) return false;
  try {
    await sendEmail({
      to,
      subject: `[PatronWire] ${subject}`.replace(/[\r\n]+/g, " ").slice(0, 200),
      text,
      kind,
      replyTo,
      headers: { "X-Entity-Ref-ID": `${kind}-${Date.now()}` },
    });
    return true;
  } catch (e) {
    console.error("[notify] owner email failed", e instanceof Error ? e.message : e);
    return false;
  }
}

export async function notifyOwnerSent(subject: string, text: string, kind = "owner"): Promise<boolean> {
  const to = env.ownerEmail();
  if (!to || !env.resendKey()) return false;
  try {
    await sendEmail({ to, subject: `[PatronWire] ${subject}`.replace(/[\r\n]+/g, " ").slice(0, 200), text, kind });
    return true;
  } catch (e) {
    console.error("[notify] owner email failed", e instanceof Error ? e.message : e);
    return false;
  }
}
