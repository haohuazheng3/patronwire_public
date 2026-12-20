/**
 * A variable that is really set. Pulling a deployment's environment writes the literal "[SENSITIVE]" for values it
 * may not read: a placeholder, not a key, and it must not shadow a real value under another name.
 */
function realValue(v: string | undefined): string {
  return v && !v.startsWith("[") ? v : "";
}

/** Environment access with explicit names; never log values. */
export const env = {
  siteUrl: () => process.env.NEXT_PUBLIC_SITE_URL ?? "https://patronwire.com",
  indexable: () => process.env.NEXT_PUBLIC_INDEXABLE === "1",
  isProd: () => process.env.VERCEL_ENV === "production",
  cronSecret: () => process.env.CRON_SECRET ?? "",
  inboxIngestSecret: () => process.env.INBOX_INGEST_SECRET ?? "",
  mailWorkerUrl: () => process.env.MAIL_WORKER_URL ?? "",
  mailWorkerToken: () => process.env.MAIL_WORKER_TOKEN ?? "",
  adminPassword: () => process.env.ADMIN_PASSWORD ?? "",
  adminSessionSecret: () => process.env.ADMIN_SESSION_SECRET ?? "",
  adminEmails: () =>
    (process.env.ADMIN_EMAILS ?? "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  ownerEmail: () => process.env.OWNER_EMAIL ?? "",
  contactEmail: () => "contact@patronwire.com",
  resendKey: () => process.env.RESEND_API_KEY ?? "",
  alertsFrom: () => process.env.ALERTS_FROM ?? "PatronWire <alerts@patronwire.com>",
  /**
   * The Stripe API key. It is an organisation key (used with STRIPE_CONTEXT), so it is named STRIPE_ORG_API.
   * STRIPE_SECRET_KEY is the earlier name, still read when the new one is absent so a deployment keeps working
   * while its variables are renamed; drop the fallback once STRIPE_ORG_API is confirmed set in every environment.
   */
  stripeKey: () => realValue(process.env.STRIPE_ORG_API) || realValue(process.env.STRIPE_SECRET_KEY),
  stripeContext: () => process.env.STRIPE_CONTEXT ?? "",
  stripeWebhookSecret: () => process.env.STRIPE_WEBHOOK_SECRET ?? "",
  stripeApiVersion: () => process.env.STRIPE_API_VERSION ?? "2026-09-30.endive",
  /** Price ids per plan × interval: STRIPE_PRICE_SCOUT_MONTH, STRIPE_PRICE_PRO_YEAR… */
  stripePrice: (plan: string, interval: "month" | "year") => process.env[`STRIPE_PRICE_${plan.toUpperCase()}_${interval.toUpperCase()}`] ?? "",
  stripePortalConfig: () => process.env.STRIPE_PORTAL_CONFIG ?? "",
  /**
   * Promotion codes Checkout accepts, comma-separated (STRIPE_PROMO_CODES). Empty = none. The Stripe account is
   * shared with sibling products and promotion codes are account-wide, so only the codes named here may be used on
   * this site; Checkout's own "add promotion code" box stays off.
   */
  /** Google service-account key file (whole JSON, base64) for the Search Console pull; "" = not configured. */
  googleServiceAccountB64: () => realValue(process.env.GOOGLE_SERVICE_ACCOUNT_B64),
  stripePromoCodes: () =>
    (process.env.STRIPE_PROMO_CODES ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  vapidPublicKey: () => process.env.VAPID_PUBLIC_KEY ?? "",
  vapidPrivateKey: () => process.env.VAPID_PRIVATE_KEY ?? "",
  vapidSubject: () => process.env.VAPID_SUBJECT ?? "mailto:alerts@patronwire.com",
  flowglanceKey: () => (process.env.NEXT_PUBLIC_FLOWGLANCE_KEY ?? "").trim(),
  /** YouTube Data API v3 key (optional: the YouTube source stays off without it). */
  youtubeKey: () => process.env.YOUTUBE_API_KEY ?? "",
  /** Shared secret for WebSub callbacks (hub.secret → X-Hub-Signature). */
  websubSecret: () => process.env.WEBSUB_SECRET ?? "",
  githubWebhookSecret: () => process.env.GITHUB_WEBHOOK_SECRET ?? "",
  vercelDeployHook: () => process.env.VERCEL_DEPLOY_HOOK_URL ?? "",
  /** IndexNow key; "" unless it is the spec's 8-128 of [A-Za-z0-9-], so a malformed key skips pings instead of failing them. */
  indexNowKey: () => {
    const k = process.env.INDEXNOW_KEY ?? "";
    return /^[A-Za-z0-9-]{8,128}$/.test(k) ? k : "";
  },
  /** HMAC key for one-click unsubscribe links (lib/alerts/unsubscribe.ts). */
  unsubscribeSecret: () => process.env.UNSUBSCRIBE_SECRET ?? "",
  /** "1" lets YouTube-derived data into public snapshots and cross-channel counts (internal notes rule 4). */
  ytDerivedPublic: () => process.env.YT_DERIVED_PUBLIC === "1",
  /** Identifies our fetcher to the sites we read (feeds, program pages). */
  crawlerUa: () => "PatronWireBot/1.0 (+https://patronwire.com/bot)",
};

/** Constant-time string compare for bearer tokens. */
export function safeEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function bearerOk(req: Request, expected: string): boolean {
  const h = req.headers.get("authorization") ?? "";
  const tok = h.startsWith("Bearer ") ? h.slice(7).trim() : "";
  return safeEqual(tok, expected);
}

/** Vercel Cron sends `Authorization: Bearer $CRON_SECRET`. */
export function cronOk(req: Request): boolean {
  return bearerOk(req, env.cronSecret());
}
