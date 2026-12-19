/**
 * Owner emails that carry a reply address (contact messages, removal requests): pressing Reply in the owner's mail
 * answers the sender directly. lib/mail/send.ts notifyOwner has no reply-to, so this goes through sendEmail itself.
 * Never throws: the message is already stored, and /admin/messages shows it either way.
 *
 * Deliberately no automatic acknowledgement to the address typed into a public form: that would let anyone make
 * patronwire.com email any address (a spam relay with our domain's reputation).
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
