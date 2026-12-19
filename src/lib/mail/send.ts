/**
 * The one way the site sends email (Resend). Alerts, digests, contact replies and owner notices all go through
 * sendEmail; templates live next to their feature (lib/mail/templates/*). The Resend account's quota is shared with
 * other sites: prefer digests over many single emails.
 */
import { Resend } from "resend";
import { env } from "../env";

let _client: Resend | null = null;
function client(): Resend {
  if (_client) return _client;
  const key = env.resendKey();
  if (!key) throw new Error("RESEND_API_KEY is not set");
  _client = new Resend(key);
  return _client;
}

/** Replies to our emails go to contact@ (Cloudflare Email Routing forwards it); alerts@ receives nothing. */
export const SUPPORT_REPLY_TO = "contact@patronwire.com";

export interface EmailInput {
  to: string;
  subject: string;
  text: string;
  html?: string;
  /** Resend tag, e.g. "alert", "digest", "contact". */
  kind: string;
  replyTo?: string;
  /** Extra headers (List-Unsubscribe for digests, X-Entity-Ref-ID to stop Gmail threading). */
  headers?: Record<string, string>;
}

type SendResult = { data: { id?: string } | null; error: { name: string; message: string } | null };

/** Returns the Resend message id. Throws on failure (the caller records it). */
export async function sendEmail(m: EmailInput): Promise<string> {
  return withRateLimitRetry(() =>
    client().emails.send({
      from: env.alertsFrom(),
      to: m.to,
      replyTo: m.replyTo ?? SUPPORT_REPLY_TO,
      subject: m.subject,
      text: m.text,
      ...(m.html ? { html: m.html } : {}),
      ...(m.headers ? { headers: m.headers } : {}),
      tags: [{ name: "kind", value: m.kind.replace(/[^a-zA-Z0-9_-]/g, "_") }],
    }) as Promise<SendResult>,
  );
}

/** Up to 100 emails in one request (Resend batch API), for digests. Returns ids in order. */
export async function sendEmailBatch(items: EmailInput[]): Promise<string[]> {
  if (!items.length) return [];
  const out: string[] = [];
  for (let i = 0; i < items.length; i += 100) {
    const chunk = items.slice(i, i + 100);
    const res = (await client().batch.send(
      chunk.map((m) => ({
        from: env.alertsFrom(),
        to: m.to,
        replyTo: m.replyTo ?? SUPPORT_REPLY_TO,
        subject: m.subject,
        text: m.text,
        ...(m.html ? { html: m.html } : {}),
        ...(m.headers ? { headers: m.headers } : {}),
        tags: [{ name: "kind", value: m.kind.replace(/[^a-zA-Z0-9_-]/g, "_") }],
      })),
    )) as { data: { data?: { id: string }[] } | null; error: { name: string; message: string } | null };
    if (res.error) throw new Error(`${res.error.name}: ${res.error.message}`);
    out.push(...(res.data?.data ?? []).map((d) => d.id));
  }
  return out;
}

/** Email the site owner (ops notices, new contact messages). Never throws. */
export async function notifyOwner(subject: string, text: string): Promise<void> {
  const to = env.ownerEmail();
  if (!to) return;
  try {
    await sendEmail({ to, subject: `[PatronWire] ${subject}`, text, kind: "owner" });
  } catch (e) {
    console.error("[mail] owner notice failed", e instanceof Error ? e.message : e);
  }
}

/**
 * Resend rate-limits per account; a rate-limited send was not delivered, so retrying is safe: wait with jitter and
 * try again, up to ~4 s. Any other error throws at once.
 */
export async function withRateLimitRetry(
  send: () => Promise<SendResult>,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  waits: readonly number[] = [400, 900, 1300, 1600],
): Promise<string> {
  for (let attempt = 0; ; attempt++) {
    const { data, error } = await send();
    if (!error) return data?.id ?? "";
    if (error.name !== "rate_limit_exceeded" || attempt >= waits.length) throw new Error(`${error.name}: ${error.message}`);
    await sleep(waits[attempt] + Math.floor(Math.random() * 300));
  }
}
