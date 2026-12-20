/**
 * PatronWire database schema (Neon Postgres 17, Drizzle).
 *
 * Two halves:
 *  - The intelligence graph (brands ← sponsorships → creators, creator programs, spend signals, intel events):
 *    written only by the ingest pipeline (lib/intel), read by public pages (cached) and the alert engine.
 *  - Accounts (users, plans, alert rules, follows, deliveries, deals) and ops (errors, logs, rate limits, inbox).
 *
 * Rules: every write is idempotent (unique keys + ON CONFLICT). Store extracted facts and short evidence, never
 * raw HTML or full descriptions (Neon free = 1 GB). Platform-neutral columns (platform, external_id) so podcasts,
 * newsletters, YouTube, TikTok… share one shape. Anything that came from the YouTube API carries
 * `refreshedAt` and is refreshed or dropped within 30 days (YouTube API Services Developer Policies III.E.4).
 */
import {
  pgTable,
  text,
  integer,
  boolean,
  timestamp,
  jsonb,
  doublePrecision,
  bigserial,
  bigint,
  index,
  uniqueIndex,
  primaryKey,
  date,
} from "drizzle-orm/pg-core";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

/* ================================================================== intelligence graph */

/**
 * Every place we read from, with its terms. enabled=false hides all evidence from that source at the next
 * publish (kill switch); tosStatus documents why we may use it.
 */
export const sources = pgTable("sources", {
  key: text("key").primaryKey(), // podcast_rss | newsletter_rss | program_page | dub | content_rewards | ats | youtube_api | user_report | curated
  name: text("name").notNull(),
  tosUrl: text("tos_url"),
  tosStatus: text("tos_status").notNull().default("allowed"), // allowed | ambiguous | rss_only | prohibited
  enabled: boolean("enabled").notNull().default(true),
  retentionDays: integer("retention_days"), // youtube_api = 30
  notes: text("notes"),
  reviewedAt: ts("reviewed_at"),
});

/**
 * A brand (one company or product line that pays creators). Identity = the registrable domain (eTLD+1) of its
 * website; everything else (names, short links, affiliate merchant ids) maps here through brand_aliases.
 * Counters are denormalised by the pipeline (lib/intel/rollup.ts) so list pages read one row per brand.
 */
export const brands = pgTable(
  "brands",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    domain: text("domain").notNull(), // eTLD+1, lower-case: "notion.so"
    website: text("website"),
    logoUrl: text("logo_url"),
    description: text("description"), // one or two sentences, ours (never copied marketing copy)
    /** The brand's own public page for creators / partnerships / sponsorship enquiries. */
    partnerUrl: text("partner_url"),
    /** A public role address the brand lists for partnerships (partnerships@, creators@…). Never a person's email. */
    contactEmail: text("contact_email"),
    categories: text("categories").array().notNull().default([]), // niche slugs: ai-tools, vpn, finance…
    parentId: bigint("parent_id", { mode: "number" }),
    country: text("country"), // ISO-3166 alpha-2 when known
    /** Hidden from public pages (adult, gambling, scams flagged in review, or a domain that is not a brand). */
    hidden: boolean("hidden").notNull().default(false),
    /** Reviewed by a human (name, domain, categories checked). Unreviewed brands still show, labelled "auto". */
    reviewed: boolean("reviewed").notNull().default(false),
    firstSeenAt: ts("first_seen_at").notNull().defaultNow(),
    lastSeenAt: ts("last_seen_at"), // latest observed sponsorship / program / signal
    // rollups (lib/intel/rollup.ts)
    sponsorships30d: integer("sponsorships_30d").notNull().default(0),
    sponsorships90d: integer("sponsorships_90d").notNull().default(0),
    sponsorshipsAll: integer("sponsorships_all").notNull().default(0),
    creators90d: integer("creators_90d").notNull().default(0),
    platforms: text("platforms").array().notNull().default([]), // platforms seen in the last 365 days
    /** Has sponsored a creator under 10k audience (or an "indie" show) in the last 180 days. */
    smallCreatorFriendly: boolean("small_creator_friendly").notNull().default(false),
    hasOpenProgram: boolean("has_open_program").notNull().default(false),
    /** active (sponsored in 30d) | cooling (30–90d) | dormant (>90d) | new (first seen ≤ 30d ago). */
    momentum: text("momentum").notNull().default("dormant"),
    rolledUpAt: ts("rolled_up_at"),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("brands_slug_idx").on(t.slug),
    uniqueIndex("brands_domain_idx").on(t.domain),
    index("brands_seen_idx").on(t.lastSeenAt),
    index("brands_s90_idx").on(t.sponsorships90d),
  ],
);

/** Every string that identifies a brand: extra domains, brand short links, names, affiliate merchant keys. */
export const brandAliases = pgTable(
  "brand_aliases",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    brandId: bigint("brand_id", { mode: "number" }).notNull(),
    kind: text("kind").notNull(), // domain | shortlink | name | merchant (network:key) | promo_host
    value: text("value").notNull(), // normalised lower-case
    /** A name that is also a common word (Notion, Arc, Brilliant): matches only next to a disclosure phrase. */
    ambiguous: boolean("ambiguous").notNull().default(false),
    source: text("source").notNull().default("pipeline"), // seed | pipeline | review
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("brand_aliases_kv_idx").on(t.kind, t.value), index("brand_aliases_brand_idx").on(t.brandId)],
);

/**
 * A creator outlet we track: a podcast feed, a newsletter, a YouTube channel… `audience` is the best public size
 * figure (subscribers / estimated listeners); `audienceBand` buckets it for matching (nano <10k, micro <100k…).
 */
export const creators = pgTable(
  "creators",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    platform: text("platform").notNull(), // podcast | newsletter | youtube | tiktok | instagram | twitch | blog
    externalId: text("external_id").notNull(), // feed url hash, apple id, channel id…
    slug: text("slug").notNull(),
    title: text("title").notNull(),
    url: text("url"), // public home page
    feedUrl: text("feed_url"), // RSS/Atom we poll (podcast, newsletter)
    imageUrl: text("image_url"),
    author: text("author"),
    categories: text("categories").array().notNull().default([]),
    language: text("language"),
    country: text("country"),
    audience: integer("audience"),
    audienceBand: text("audience_band"), // nano | micro | mid | macro | mega | unknown
    /** Apple chart / directory rank at discovery, a proxy for size where no public count exists. */
    rankHint: integer("rank_hint"),
    discoveredVia: text("discovered_via"), // apple-top | apple-search | seed | user | related
    /** Podcast feed uses dynamic ad insertion (megaphone adchoices…): show notes miss some sponsors. */
    dai: boolean("dai").notNull().default(false),
    tracked: boolean("tracked").notNull().default(true),
    hidden: boolean("hidden").notNull().default(false), // opt-out / takedown
    // polling state
    etag: text("etag"),
    lastModified: text("last_modified"),
    lastPolledAt: ts("last_polled_at"),
    nextPollAt: ts("next_poll_at"),
    lastItemAt: ts("last_item_at"),
    failCount: integer("fail_count").notNull().default(0),
    lastError: text("last_error"),
    /** Set for anything that came from the YouTube API: refresh or drop within 30 days. */
    refreshedAt: ts("refreshed_at"),
    sponsorships90d: integer("sponsorships_90d").notNull().default(0),
    sponsorshipsAll: integer("sponsorships_all").notNull().default(0),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("creators_platform_ext_idx").on(t.platform, t.externalId),
    uniqueIndex("creators_slug_idx").on(t.slug),
    index("creators_poll_idx").on(t.tracked, t.nextPollAt),
  ],
);

/** One piece of content (episode, issue, video). Only what evidence needs: no full descriptions. */
export const contentItems = pgTable(
  "content_items",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    creatorId: bigint("creator_id", { mode: "number" }).notNull(),
    platform: text("platform").notNull(),
    externalId: text("external_id").notNull(), // guid / video id (hashed when long)
    title: text("title").notNull(),
    url: text("url"),
    publishedAt: ts("published_at"),
    /** YouTube: creator-declared paid product placement (null = not set / unknown). */
    paidPlacement: boolean("paid_placement"),
    /** sha1 of the description we parsed: re-parse only when it changes. */
    descHash: text("desc_hash"),
    parsedAt: ts("parsed_at"),
    sponsorCount: integer("sponsor_count").notNull().default(0),
    refreshedAt: ts("refreshed_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("content_items_creator_ext_idx").on(t.creatorId, t.externalId),
    index("content_items_published_idx").on(t.publishedAt),
  ],
);

/**
 * An observed sponsorship: brand B paid (or appears to have paid) creator C, seen in content item I.
 * `kind`: paid (disclosed ad / sponsor read) | affiliate | gifted | program (creator says they're in a brand's
 * program) | declared (platform paid-placement flag only). `confidence` 0–100 from lib/intel/detect.ts.
 * `evidence` is a ≤280-char snippet around the match; `evidenceUrl` the public page it came from.
 */
export const sponsorships = pgTable(
  "sponsorships",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    brandId: bigint("brand_id", { mode: "number" }).notNull(),
    creatorId: bigint("creator_id", { mode: "number" }).notNull(),
    contentItemId: bigint("content_item_id", { mode: "number" }).notNull(),
    platform: text("platform").notNull(),
    source: text("source").notNull(), // sources.key
    kind: text("kind").notNull().default("paid"),
    confidence: integer("confidence").notNull().default(50),
    signals: text("signals").array().notNull().default([]), // disclosure | link | promo_code | utm | vanity_path | flag | header_block
    evidence: text("evidence"),
    evidenceUrl: text("evidence_url"),
    linkUrl: text("link_url"), // the sponsor link as published (tracking params stripped of personal ids)
    landingDomain: text("landing_domain"),
    promoCode: text("promo_code"),
    observedAt: ts("observed_at").notNull(), // the content's publish time
    detectedAt: ts("detected_at").notNull().defaultNow(),
    /** Seen first more than 7 days after publication: never an instant alert. */
    late: boolean("late").notNull().default(false),
    /** active | source_gone | disputed | retracted */
    status: text("status").notNull().default("active"),
    /** Hidden by review or because the content disappeared. */
    hidden: boolean("hidden").notNull().default(false),
  },
  (t) => [
    uniqueIndex("sponsorships_brand_item_idx").on(t.brandId, t.contentItemId),
    index("sponsorships_brand_obs_idx").on(t.brandId, t.observedAt),
    index("sponsorships_creator_obs_idx").on(t.creatorId, t.observedAt),
    index("sponsorships_detected_idx").on(t.detectedAt),
    index("sponsorships_obs_idx").on(t.observedAt),
  ],
);

/**
 * A paid opportunity a brand publishes for creators: its own creator / affiliate / ambassador page, a pay-per-view
 * campaign on a marketplace, a listing on an affiliate marketplace. Terms are public facts, shown in full on public
 * pages; members pay for alerts, eligibility filtering and change history. Every extracted field may carry its
 * source in fieldSources ({field: {url, at}}); conflicting sources are flagged, never silently merged.
 */
export const creatorPrograms = pgTable(
  "creator_programs",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    brandId: bigint("brand_id", { mode: "number" }).notNull(),
    slug: text("slug").notNull(),
    title: text("title").notNull(),
    url: text("url").notNull(),
    applyUrl: text("apply_url"),
    /** affiliate | creator_paid | cpm_campaign | ambassador | ugc | credits_only */
    kind: text("kind").notNull().default("creator_paid"),
    /** in_house | dub | content_rewards | partnerstack | impact | google_form | typeform | other */
    platformHost: text("platform_host").notNull().default("in_house"),
    /** flat_fee | cpm | rev_share | cpa | cpl | product_only | hybrid | unknown — shown first everywhere. */
    payModel: text("pay_model").notNull().default("unknown"),
    payMin: integer("pay_min"), // USD flat fee range per deliverable
    payMax: integer("pay_max"),
    commissionPct: doublePrecision("commission_pct"),
    commissionMonths: integer("commission_months"),
    cookieDays: integer("cookie_days"),
    cpmUsd: doublePrecision("cpm_usd"), // per 1,000 views
    cpaUsd: doublePrecision("cpa_usd"), // per sale / lead
    capPerPostUsd: integer("cap_per_post_usd"),
    budgetTotalUsd: integer("budget_total_usd"), // campaigns
    budgetRemainingUsd: integer("budget_remaining_usd"),
    minAudience: integer("min_audience"),
    platforms: text("platforms").array().notNull().default([]),
    categories: text("categories").array().notNull().default([]),
    summary: text("summary"), // ours, one or two sentences
    requirements: text("requirements"),
    contactEmail: text("contact_email"), // public role address on the page, if any
    /** open | closed | waitlist | invite_only | unknown */
    status: text("status").notNull().default("open"),
    /** auto (extracted, high confidence) | verified (human) | pending (needs review: not public, no alerts) | rejected */
    reviewState: text("review_state").notNull().default("pending"),
    source: text("source").notNull().default("curated"), // sources.key
    fieldSources: jsonb("field_sources").$type<Record<string, { url: string; at: string; conflict?: boolean }>>(),
    confidence: integer("confidence").notNull().default(70),
    contentHash: text("content_hash"),
    firstSeenAt: ts("first_seen_at").notNull().defaultNow(),
    lastCheckedAt: ts("last_checked_at"),
    lastChangedAt: ts("last_changed_at"),
    nextCheckAt: ts("next_check_at"),
    failCount: integer("fail_count").notNull().default(0),
    hidden: boolean("hidden").notNull().default(false),
  },
  (t) => [
    uniqueIndex("creator_programs_url_idx").on(t.url),
    uniqueIndex("creator_programs_slug_idx").on(t.slug),
    index("creator_programs_brand_idx").on(t.brandId),
    index("creator_programs_check_idx").on(t.nextCheckAt),
  ],
);

/** Term changes of a program (Pro: change history). One row per detected change of the extracted fields. */
export const programChanges = pgTable(
  "program_changes",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    programId: bigint("program_id", { mode: "number" }).notNull(),
    changedAt: ts("changed_at").notNull().defaultNow(),
    before: jsonb("before").$type<Record<string, unknown>>(),
    after: jsonb("after").$type<Record<string, unknown>>().notNull(),
    fields: text("fields").array().notNull().default([]),
  },
  (t) => [index("program_changes_program_idx").on(t.programId, t.changedAt)],
);

/**
 * Spend / lead signals that are not a sponsorship: the brand is hiring for creator marketing, opened an affiliate
 * program, raised money, launched… `kind`: hiring | funding | launch | affiliate_network | ad_spend.
 */
export const brandSignals = pgTable(
  "brand_signals",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    brandId: bigint("brand_id", { mode: "number" }).notNull(),
    kind: text("kind").notNull(),
    title: text("title").notNull(),
    url: text("url").notNull(),
    detail: jsonb("detail").$type<Record<string, unknown>>(),
    observedAt: ts("observed_at").notNull(),
    detectedAt: ts("detected_at").notNull().defaultNow(),
    expiresAt: ts("expires_at"), // a job post that closed
  },
  (t) => [uniqueIndex("brand_signals_url_idx").on(t.brandId, t.url), index("brand_signals_obs_idx").on(t.observedAt)],
);

/** Brand → careers board token we probed (greenhouse | lever | ashby) and when. */
export const brandBoards = pgTable(
  "brand_boards",
  {
    brandId: bigint("brand_id", { mode: "number" }).notNull(),
    provider: text("provider").notNull(),
    token: text("token").notNull(),
    found: boolean("found").notNull().default(false),
    lastCheckedAt: ts("last_checked_at"),
  },
  (t) => [primaryKey({ name: "brand_boards_pk", columns: [t.brandId, t.provider] })],
);

/** Each raw link resolved once (affiliate redirect chains count clicks: never re-resolve). */
export const linkResolutions = pgTable("link_resolutions", {
  urlHash: text("url_hash").primaryKey(),
  url: text("url").notNull(),
  finalUrl: text("final_url"),
  finalDomain: text("final_domain"),
  hops: integer("hops").notNull().default(0),
  status: integer("status"),
  resolvedAt: ts("resolved_at").notNull().defaultNow(),
});

/** Domains seen in sponsor positions that are not yet a brand: the review queue, ordered by how often they recur. */
export const domainCandidates = pgTable(
  "domain_candidates",
  {
    domain: text("domain").primaryKey(),
    seen: integer("seen").notNull().default(1),
    creators: integer("creators").notNull().default(1),
    sampleEvidence: text("sample_evidence"),
    siteName: text("site_name"),
    status: text("status").notNull().default("pending"), // pending | promoted | rejected | infra
    firstSeenAt: ts("first_seen_at").notNull().defaultNow(),
    lastSeenAt: ts("last_seen_at").notNull().defaultNow(),
  },
  (t) => [index("domain_candidates_status_idx").on(t.status, t.seen)],
);

/**
 * Something alert-worthy happened. One row per fact (dedupeKey unique), created by the pipeline; the alert engine
 * matches rows to rules. `backfill` = found while importing history: shown in feeds, never pushed.
 * kinds: sponsorship | brand_new | brand_back | brand_new_platform | small_creator | program_opened |
 *        program_changed | hiring | spend_burst
 */
export const intelEvents = pgTable(
  "intel_events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    kind: text("kind").notNull(),
    dedupeKey: text("dedupe_key").notNull(),
    brandId: bigint("brand_id", { mode: "number" }).notNull(),
    creatorId: bigint("creator_id", { mode: "number" }),
    sponsorshipId: bigint("sponsorship_id", { mode: "number" }),
    programId: bigint("program_id", { mode: "number" }),
    signalId: bigint("signal_id", { mode: "number" }),
    platform: text("platform"),
    parentBrandId: bigint("parent_brand_id", { mode: "number" }),
    categories: text("categories").array().notNull().default([]), // brand ∪ creator niches, for matching
    audienceBand: text("audience_band"),
    payModel: text("pay_model"), // program events
    payoutUsd: integer("payout_usd"), // program events: the headline public figure, for min-pay filters
    confidence: integer("confidence").notNull().default(70),
    title: text("title").notNull(), // "Notion sponsored Lenny's Podcast"
    detail: jsonb("detail").$type<Record<string, unknown>>(),
    occurredAt: ts("occurred_at").notNull(),
    detectedAt: ts("detected_at").notNull().defaultNow(),
    backfill: boolean("backfill").notNull().default(false),
    /** The alert engine has matched this event against every rule (instant pass). */
    dispatchedAt: ts("dispatched_at"),
  },
  (t) => [
    uniqueIndex("intel_events_dedupe_idx").on(t.dedupeKey),
    index("intel_events_detected_idx").on(t.detectedAt),
    index("intel_events_brand_idx").on(t.brandId, t.occurredAt),
    index("intel_events_dispatch_idx").on(t.dispatchedAt),
  ],
);

/** One run of a pipeline stage: what it did, how long, whether it failed. Read by /api/health and admin. */
export const ingestRuns = pgTable(
  "ingest_runs",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    stage: text("stage").notNull(), // podcasts | newsletters | programs | boards | youtube | rollup | dispatch | discover
    runner: text("runner").notNull().default("vercel"), // vercel | actions | local
    startedAt: ts("started_at").notNull().defaultNow(),
    finishedAt: ts("finished_at"),
    ok: boolean("ok"),
    stats: jsonb("stats").$type<Record<string, number>>(),
    error: text("error"),
  },
  (t) => [index("ingest_runs_stage_idx").on(t.stage, t.startedAt)],
);

/** Daily public counters (the "live" numbers on the home page and the AEO stats pages). */
export const statsDaily = pgTable(
  "stats_daily",
  {
    day: date("day").notNull(),
    metric: text("metric").notNull(), // sponsorships | brands_new | creators_tracked | programs_open | events
    dim: text("dim").notNull().default(""), // platform / category, "" = total
    value: integer("value").notNull().default(0),
  },
  (t) => [primaryKey({ name: "stats_daily_pk", columns: [t.day, t.metric, t.dim] })],
);

/* ================================================================== accounts */

export const users = pgTable("users", {
  id: text("id").primaryKey(), // Clerk user id
  email: text("email").notNull(),
  stripeCustomerId: text("stripe_customer_id"),
  createdAt: ts("created_at").notNull().defaultNow(),
  lastSeenAt: ts("last_seen_at"),
  /** Pro features until this instant without a subscription: the 7-day reverse trial set at sign-up, or a comp. */
  trialEndsAt: ts("trial_ends_at"),
  /** Email every alert even when a device got the push. */
  emailWithPush: boolean("email_with_push").notNull().default(false),
  /** One-click unsubscribe (List-Unsubscribe): no digests or alert emails; account/billing email still goes. */
  emailOptOut: boolean("email_opt_out").notNull().default(false),
  /** When the "your Pro trial ends tomorrow" email went out. */
  trialNoticeAt: ts("trial_notice_at"),
  /** Local hour (0–23) and IANA zone for daily/weekly digests (weekly goes out Mondays). */
  digestHour: integer("digest_hour").notNull().default(8),
  timezone: text("timezone").notNull().default("America/New_York"),
  /** Quiet hours (local): instant pushes inside them wait until quietEnd. start == end = no quiet hours. */
  quietStart: integer("quiet_start").notNull().default(22),
  quietEnd: integer("quiet_end").notNull().default(8),
  /** The free plan's one instant alert per month: when it was last used. */
  freeInstantUsedAt: ts("free_instant_used_at"),
  pushStoppedNotifiedAt: ts("push_stopped_notified_at"),
  pushNudgeSentAt: ts("push_nudge_sent_at"),
  /** Opted in to anonymous rate benchmarks from their logged deals. */
  shareRates: boolean("share_rates").notNull().default(false),
  onboardedAt: ts("onboarded_at"),
});

/** The creator's own outlets (used to match brands to them): a channel, a podcast, a newsletter. */
export const profiles = pgTable(
  "profiles",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    platform: text("platform").notNull(),
    url: text("url"),
    name: text("name"),
    audience: integer("audience"),
    audienceBand: text("audience_band"),
    categories: text("categories").array().notNull().default([]),
    creatorId: bigint("creator_id", { mode: "number" }), // when we also track this outlet
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("profiles_user_idx").on(t.userId)],
);

export const subscriptions = pgTable(
  "subscriptions",
  {
    id: text("id").primaryKey(), // Stripe subscription id
    userId: text("user_id").notNull(),
    plan: text("plan").notNull(), // scout | pro | studio
    interval: text("interval").notNull().default("month"), // month | year
    status: text("status").notNull(), // active | trialing | past_due | canceled | incomplete | unpaid
    priceId: text("price_id"),
    currentPeriodEnd: ts("current_period_end"),
    cancelAtPeriodEnd: boolean("cancel_at_period_end").notNull().default(false),
    nextPlan: text("next_plan"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [index("subscriptions_user_idx").on(t.userId)],
);

/**
 * A saved alert rule ("tell me when…"). `filters` (lib/alerts/rules.ts RuleFilters): event kinds, categories,
 * platforms, audience bands of the sponsored creator, brand ids, creator ids, keywords, min pay, momentum.
 * `cadence` is capped by the plan at send time (a free rule set to instant still goes out weekly).
 */
export const alertRules = pgTable(
  "alert_rules",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    name: text("name").notNull(),
    filters: jsonb("filters").$type<Record<string, unknown>>().notNull(),
    cadence: text("cadence").notNull().default("instant"), // instant | daily | weekly
    channels: text("channels").array().notNull().default(["push", "email"]), // push | email | webhook
    webhookUrl: text("webhook_url"),
    active: boolean("active").notNull().default(true),
    paused: boolean("paused").notNull().default(false),
    lastMatchedAt: ts("last_matched_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [index("alert_rules_user_idx").on(t.userId)],
);

/** "Watch this brand / creator": every event about the target alerts the user (counts against plan limits). */
export const follows = pgTable(
  "follows",
  {
    userId: text("user_id").notNull(),
    targetType: text("target_type").notNull(), // brand | creator
    targetId: bigint("target_id", { mode: "number" }).notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ name: "follows_pk", columns: [t.userId, t.targetType, t.targetId] }), index("follows_target_idx").on(t.targetType, t.targetId)],
);

/**
 * A matched event for one person: their inbox. Unique (user, event): several rules hitting one fact give one alert.
 * `mode` is the cadence it is delivered under (capped by plan); `dueAt` when it may go out (quiet hours, digest).
 * state: pending → sent (instant) | digested (in a digest) | coalesced (merged into another push) | skipped.
 */
export const matches = pgTable(
  "matches",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    userId: text("user_id").notNull(),
    eventId: bigint("event_id", { mode: "number" }).notNull(),
    ruleIds: text("rule_ids").array().notNull().default([]),
    viaFollow: boolean("via_follow").notNull().default(false),
    reason: text("reason").notNull(), // "Matches your rule “AI tools under 10k”"
    mode: text("mode").notNull(), // instant | daily | weekly
    dueAt: ts("due_at").notNull().defaultNow(),
    state: text("state").notNull().default("pending"),
    createdAt: ts("created_at").notNull().defaultNow(),
    deliveredAt: ts("delivered_at"),
    digestId: bigint("digest_id", { mode: "number" }),
    seenAt: ts("seen_at"),
    dismissedAt: ts("dismissed_at"),
    savedAt: ts("saved_at"),
  },
  (t) => [
    uniqueIndex("matches_user_event_idx").on(t.userId, t.eventId),
    index("matches_user_created_idx").on(t.userId, t.createdAt),
    index("matches_due_idx").on(t.state, t.mode, t.dueAt),
  ],
);

/** One digest email/push (daily or weekly) that carried several matches. */
export const digests = pgTable(
  "digests",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    userId: text("user_id").notNull(),
    cadence: text("cadence").notNull(), // daily | weekly
    periodKey: text("period_key").notNull(), // 2026-12-19 | 2026-W51
    matchCount: integer("match_count").notNull().default(0),
    sentAt: ts("sent_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("digests_user_period_idx").on(t.userId, t.cadence, t.periodKey)],
);

/** Web Push subscriptions (one row per browser / installed app). Same shape as a sibling product's. */
export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    endpoint: text("endpoint").notNull(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    platform: text("platform").notNull().default("unknown"), // ios | android | desktop | unknown
    standalone: boolean("standalone").notNull().default(false),
    userAgent: text("user_agent"),
    createdAt: ts("created_at").notNull().defaultNow(),
    lastSeenAt: ts("last_seen_at").notNull().defaultNow(),
    lastSentAt: ts("last_sent_at"),
    lastDeliveredAt: ts("last_delivered_at"),
    disabledAt: ts("disabled_at"),
    lastError: text("last_error"),
    failCount: integer("fail_count").notNull().default(0),
    expirationTime: ts("expiration_time"),
    appServerKey: text("app_server_key"),
    pushMode: integer("push_mode").notNull().default(0),
  },
  (t) => [uniqueIndex("push_subscriptions_endpoint_idx").on(t.endpoint), index("push_subscriptions_user_idx").on(t.userId)],
);

/** Every send attempt (push / email / webhook) for a match or a digest. */
export const notifications = pgTable(
  "notifications",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    userId: text("user_id").notNull(),
    matchId: bigint("match_id", { mode: "number" }),
    digestId: bigint("digest_id", { mode: "number" }),
    channel: text("channel").notNull(), // push | email | webhook
    status: text("status").notNull(), // sent | failed | skipped
    providerId: text("provider_id"),
    error: text("error"),
    latencyMs: integer("latency_ms"),
    createdAt: ts("created_at").notNull().defaultNow(),
    deliveredAt: ts("delivered_at"),
  },
  (t) => [index("notifications_user_idx").on(t.userId, t.createdAt), index("notifications_match_idx").on(t.matchId)],
);

/** The creator's own deal pipeline: to contact → contacted → replied → negotiating → signed (→ paid / lost). */
export const deals = pgTable(
  "deals",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    brandId: bigint("brand_id", { mode: "number" }),
    brandName: text("brand_name").notNull(),
    stage: text("stage").notNull().default("to_contact"),
    amountCents: integer("amount_cents"),
    currency: text("currency").notNull().default("USD"),
    deliverable: text("deliverable"), // integration | dedicated | short | newsletter_ad | podcast_read | other
    platform: text("platform"),
    contactUrl: text("contact_url"),
    notes: text("notes"),
    matchId: bigint("match_id", { mode: "number" }),
    contactedAt: ts("contacted_at"),
    closedAt: ts("closed_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [index("deals_user_idx").on(t.userId, t.updatedAt)],
);

/** Monthly usage counters for plan limits (profile views, exports). key = "views:2026-12", "exports:2026-12". */
export const usageCounters = pgTable(
  "usage_counters",
  {
    userId: text("user_id").notNull(),
    key: text("key").notNull(),
    count: integer("count").notNull().default(0),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ name: "usage_counters_pk", columns: [t.userId, t.key] })],
);

export const stripeEvents = pgTable("stripe_events", {
  id: text("id").primaryKey(),
  type: text("type").notNull(),
  receivedAt: ts("received_at").notNull().defaultNow(),
});

/* ================================================================== ops */

/** Error inbox: grouped by fingerprint (error name + first stack frame + route). */
export const errorGroups = pgTable(
  "error_groups",
  {
    fingerprint: text("fingerprint").primaryKey(),
    source: text("source").notNull(), // server | client | edge | cron | worker
    severity: text("severity").notNull().default("error"), // error | warn
    message: text("message").notNull(),
    route: text("route"),
    sample: jsonb("sample").$type<Record<string, unknown>>(),
    count: integer("count").notNull().default(1),
    firstSeenAt: ts("first_seen_at").notNull().defaultNow(),
    lastSeenAt: ts("last_seen_at").notNull().defaultNow(),
    resolvedAt: ts("resolved_at"),
  },
  (t) => [index("error_groups_last_idx").on(t.lastSeenAt)],
);

export const opsLog = pgTable(
  "ops_log",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    at: ts("at").notNull().defaultNow(),
    source: text("source").notNull(),
    level: text("level").notNull().default("info"),
    message: text("message").notNull(),
    data: jsonb("data").$type<Record<string, unknown>>(),
  },
  (t) => [index("ops_log_at_idx").on(t.at)],
);

export const contactMessages = pgTable("contact_messages", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  email: text("email").notNull(),
  topic: text("topic"),
  message: text("message").notNull(),
  ip: text("ip"),
  createdAt: ts("created_at").notNull().defaultNow(),
  handledAt: ts("handled_at"),
});

/** Removal / opt-out requests from creators or brands (/remove): processed within 7 days. */
export const optOuts = pgTable("opt_outs", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  url: text("url").notNull(), // the page or outlet to remove
  email: text("email").notNull(),
  relation: text("relation"), // creator | brand | other
  reason: text("reason"),
  ip: text("ip"),
  createdAt: ts("created_at").notNull().defaultNow(),
  processedAt: ts("processed_at"),
  outcome: text("outcome"),
});

/** test@patronwire.com inbox (Cloudflare Email Routing → worker → /api/inbox/ingest). */
export const inboxMessages = pgTable(
  "inbox_messages",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    to: text("to").notNull(),
    from: text("from").notNull(),
    subject: text("subject"),
    text: text("text"),
    html: text("html"),
    headers: jsonb("headers").$type<Record<string, string>>(),
    auth: jsonb("auth").$type<{ spf?: string; dkim?: string; dmarc?: string }>(),
    receivedAt: ts("received_at").notNull().defaultNow(),
  },
  (t) => [index("inbox_received_idx").on(t.receivedAt)],
);

export const rateLimits = pgTable("rate_limits", {
  key: text("key").primaryKey(),
  count: integer("count").notNull().default(0),
  resetAt: ts("reset_at").notNull(),
});

export const appState = pgTable("app_state", {
  key: text("key").primaryKey(),
  value: jsonb("value").$type<unknown>().notNull(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

/** Google Search Console daily rows (pulled by /api/cron/gsc). */
export const gscDaily = pgTable(
  "gsc_daily",
  {
    date: date("date").notNull(),
    query: text("query").notNull(),
    page: text("page").notNull(),
    clicks: integer("clicks").notNull().default(0),
    impressions: integer("impressions").notNull().default(0),
    ctr: doublePrecision("ctr").notNull().default(0),
    position: doublePrecision("position").notNull().default(0),
  },
  (t) => [primaryKey({ name: "gsc_daily_pk", columns: [t.date, t.query, t.page] })],
);
