CREATE TABLE "alert_rules" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"filters" jsonb NOT NULL,
	"cadence" text DEFAULT 'instant' NOT NULL,
	"channels" text[] DEFAULT '{"push","email"}' NOT NULL,
	"webhook_url" text,
	"active" boolean DEFAULT true NOT NULL,
	"paused" boolean DEFAULT false NOT NULL,
	"last_matched_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "app_state" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "brand_aliases" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"brand_id" bigint NOT NULL,
	"kind" text NOT NULL,
	"value" text NOT NULL,
	"ambiguous" boolean DEFAULT false NOT NULL,
	"source" text DEFAULT 'pipeline' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "brand_boards" (
	"brand_id" bigint NOT NULL,
	"provider" text NOT NULL,
	"token" text NOT NULL,
	"found" boolean DEFAULT false NOT NULL,
	"last_checked_at" timestamp with time zone,
	CONSTRAINT "brand_boards_pk" PRIMARY KEY("brand_id","provider")
);
--> statement-breakpoint
CREATE TABLE "brand_signals" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"brand_id" bigint NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"url" text NOT NULL,
	"detail" jsonb,
	"observed_at" timestamp with time zone NOT NULL,
	"detected_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "brands" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"domain" text NOT NULL,
	"website" text,
	"logo_url" text,
	"description" text,
	"partner_url" text,
	"contact_email" text,
	"categories" text[] DEFAULT '{}' NOT NULL,
	"parent_id" bigint,
	"country" text,
	"hidden" boolean DEFAULT false NOT NULL,
	"reviewed" boolean DEFAULT false NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone,
	"sponsorships_30d" integer DEFAULT 0 NOT NULL,
	"sponsorships_90d" integer DEFAULT 0 NOT NULL,
	"sponsorships_all" integer DEFAULT 0 NOT NULL,
	"creators_90d" integer DEFAULT 0 NOT NULL,
	"platforms" text[] DEFAULT '{}' NOT NULL,
	"small_creator_friendly" boolean DEFAULT false NOT NULL,
	"has_open_program" boolean DEFAULT false NOT NULL,
	"momentum" text DEFAULT 'dormant' NOT NULL,
	"rolled_up_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "contact_messages" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"topic" text,
	"message" text NOT NULL,
	"ip" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"handled_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "content_items" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"creator_id" bigint NOT NULL,
	"platform" text NOT NULL,
	"external_id" text NOT NULL,
	"title" text NOT NULL,
	"url" text,
	"published_at" timestamp with time zone,
	"paid_placement" boolean,
	"desc_hash" text,
	"parsed_at" timestamp with time zone,
	"sponsor_count" integer DEFAULT 0 NOT NULL,
	"refreshed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "creator_programs" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"brand_id" bigint NOT NULL,
	"slug" text NOT NULL,
	"title" text NOT NULL,
	"url" text NOT NULL,
	"apply_url" text,
	"kind" text DEFAULT 'creator_paid' NOT NULL,
	"platform_host" text DEFAULT 'in_house' NOT NULL,
	"pay_model" text DEFAULT 'unknown' NOT NULL,
	"pay_min" integer,
	"pay_max" integer,
	"commission_pct" double precision,
	"commission_months" integer,
	"cookie_days" integer,
	"cpm_usd" double precision,
	"cpa_usd" double precision,
	"cap_per_post_usd" integer,
	"budget_total_usd" integer,
	"budget_remaining_usd" integer,
	"min_audience" integer,
	"platforms" text[] DEFAULT '{}' NOT NULL,
	"categories" text[] DEFAULT '{}' NOT NULL,
	"summary" text,
	"requirements" text,
	"contact_email" text,
	"status" text DEFAULT 'open' NOT NULL,
	"review_state" text DEFAULT 'pending' NOT NULL,
	"source" text DEFAULT 'curated' NOT NULL,
	"field_sources" jsonb,
	"confidence" integer DEFAULT 70 NOT NULL,
	"content_hash" text,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_checked_at" timestamp with time zone,
	"last_changed_at" timestamp with time zone,
	"next_check_at" timestamp with time zone,
	"fail_count" integer DEFAULT 0 NOT NULL,
	"hidden" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "creators" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"platform" text NOT NULL,
	"external_id" text NOT NULL,
	"slug" text NOT NULL,
	"title" text NOT NULL,
	"url" text,
	"feed_url" text,
	"image_url" text,
	"author" text,
	"categories" text[] DEFAULT '{}' NOT NULL,
	"language" text,
	"country" text,
	"audience" integer,
	"audience_band" text,
	"rank_hint" integer,
	"discovered_via" text,
	"dai" boolean DEFAULT false NOT NULL,
	"tracked" boolean DEFAULT true NOT NULL,
	"hidden" boolean DEFAULT false NOT NULL,
	"etag" text,
	"last_modified" text,
	"last_polled_at" timestamp with time zone,
	"next_poll_at" timestamp with time zone,
	"last_item_at" timestamp with time zone,
	"fail_count" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"refreshed_at" timestamp with time zone,
	"sponsorships_90d" integer DEFAULT 0 NOT NULL,
	"sponsorships_all" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "deals" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"brand_id" bigint,
	"brand_name" text NOT NULL,
	"stage" text DEFAULT 'to_contact' NOT NULL,
	"amount_cents" integer,
	"currency" text DEFAULT 'USD' NOT NULL,
	"deliverable" text,
	"platform" text,
	"contact_url" text,
	"notes" text,
	"match_id" bigint,
	"contacted_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "digests" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"cadence" text NOT NULL,
	"period_key" text NOT NULL,
	"match_count" integer DEFAULT 0 NOT NULL,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "domain_candidates" (
	"domain" text PRIMARY KEY NOT NULL,
	"seen" integer DEFAULT 1 NOT NULL,
	"creators" integer DEFAULT 1 NOT NULL,
	"sample_evidence" text,
	"site_name" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "error_groups" (
	"fingerprint" text PRIMARY KEY NOT NULL,
	"source" text NOT NULL,
	"severity" text DEFAULT 'error' NOT NULL,
	"message" text NOT NULL,
	"route" text,
	"sample" jsonb,
	"count" integer DEFAULT 1 NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "follows" (
	"user_id" text NOT NULL,
	"target_type" text NOT NULL,
	"target_id" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "follows_pk" PRIMARY KEY("user_id","target_type","target_id")
);
--> statement-breakpoint
CREATE TABLE "gsc_daily" (
	"date" date NOT NULL,
	"query" text NOT NULL,
	"page" text NOT NULL,
	"clicks" integer DEFAULT 0 NOT NULL,
	"impressions" integer DEFAULT 0 NOT NULL,
	"ctr" double precision DEFAULT 0 NOT NULL,
	"position" double precision DEFAULT 0 NOT NULL,
	CONSTRAINT "gsc_daily_pk" PRIMARY KEY("date","query","page")
);
--> statement-breakpoint
CREATE TABLE "inbox_messages" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"to" text NOT NULL,
	"from" text NOT NULL,
	"subject" text,
	"text" text,
	"html" text,
	"headers" jsonb,
	"auth" jsonb,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ingest_runs" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"stage" text NOT NULL,
	"runner" text DEFAULT 'vercel' NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"ok" boolean,
	"stats" jsonb,
	"error" text
);
--> statement-breakpoint
CREATE TABLE "intel_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"dedupe_key" text NOT NULL,
	"brand_id" bigint NOT NULL,
	"creator_id" bigint,
	"sponsorship_id" bigint,
	"program_id" bigint,
	"signal_id" bigint,
	"platform" text,
	"parent_brand_id" bigint,
	"categories" text[] DEFAULT '{}' NOT NULL,
	"audience_band" text,
	"pay_model" text,
	"payout_usd" integer,
	"confidence" integer DEFAULT 70 NOT NULL,
	"title" text NOT NULL,
	"detail" jsonb,
	"occurred_at" timestamp with time zone NOT NULL,
	"detected_at" timestamp with time zone DEFAULT now() NOT NULL,
	"backfill" boolean DEFAULT false NOT NULL,
	"dispatched_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "link_resolutions" (
	"url_hash" text PRIMARY KEY NOT NULL,
	"url" text NOT NULL,
	"final_url" text,
	"final_domain" text,
	"hops" integer DEFAULT 0 NOT NULL,
	"status" integer,
	"resolved_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "matches" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"event_id" bigint NOT NULL,
	"rule_ids" text[] DEFAULT '{}' NOT NULL,
	"via_follow" boolean DEFAULT false NOT NULL,
	"reason" text NOT NULL,
	"mode" text NOT NULL,
	"due_at" timestamp with time zone DEFAULT now() NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"delivered_at" timestamp with time zone,
	"digest_id" bigint,
	"seen_at" timestamp with time zone,
	"dismissed_at" timestamp with time zone,
	"saved_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"match_id" bigint,
	"digest_id" bigint,
	"channel" text NOT NULL,
	"status" text NOT NULL,
	"provider_id" text,
	"error" text,
	"latency_ms" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"delivered_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "ops_log" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"source" text NOT NULL,
	"level" text DEFAULT 'info' NOT NULL,
	"message" text NOT NULL,
	"data" jsonb
);
--> statement-breakpoint
CREATE TABLE "opt_outs" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"url" text NOT NULL,
	"email" text NOT NULL,
	"relation" text,
	"reason" text,
	"ip" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone,
	"outcome" text
);
--> statement-breakpoint
CREATE TABLE "profiles" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"platform" text NOT NULL,
	"url" text,
	"name" text,
	"audience" integer,
	"audience_band" text,
	"categories" text[] DEFAULT '{}' NOT NULL,
	"creator_id" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "program_changes" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"program_id" bigint NOT NULL,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"before" jsonb,
	"after" jsonb NOT NULL,
	"fields" text[] DEFAULT '{}' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "push_subscriptions" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"endpoint" text NOT NULL,
	"p256dh" text NOT NULL,
	"auth" text NOT NULL,
	"platform" text DEFAULT 'unknown' NOT NULL,
	"standalone" boolean DEFAULT false NOT NULL,
	"user_agent" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_sent_at" timestamp with time zone,
	"last_delivered_at" timestamp with time zone,
	"disabled_at" timestamp with time zone,
	"last_error" text,
	"fail_count" integer DEFAULT 0 NOT NULL,
	"expiration_time" timestamp with time zone,
	"app_server_key" text,
	"push_mode" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rate_limits" (
	"key" text PRIMARY KEY NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	"reset_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sources" (
	"key" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"tos_url" text,
	"tos_status" text DEFAULT 'allowed' NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"retention_days" integer,
	"notes" text,
	"reviewed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "sponsorships" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"brand_id" bigint NOT NULL,
	"creator_id" bigint NOT NULL,
	"content_item_id" bigint NOT NULL,
	"platform" text NOT NULL,
	"source" text NOT NULL,
	"kind" text DEFAULT 'paid' NOT NULL,
	"confidence" integer DEFAULT 50 NOT NULL,
	"signals" text[] DEFAULT '{}' NOT NULL,
	"evidence" text,
	"evidence_url" text,
	"link_url" text,
	"landing_domain" text,
	"promo_code" text,
	"observed_at" timestamp with time zone NOT NULL,
	"detected_at" timestamp with time zone DEFAULT now() NOT NULL,
	"late" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"hidden" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "stats_daily" (
	"day" date NOT NULL,
	"metric" text NOT NULL,
	"dim" text DEFAULT '' NOT NULL,
	"value" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "stats_daily_pk" PRIMARY KEY("day","metric","dim")
);
--> statement-breakpoint
CREATE TABLE "stripe_events" (
	"id" text PRIMARY KEY NOT NULL,
	"type" text NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "subscriptions" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"plan" text NOT NULL,
	"interval" text DEFAULT 'month' NOT NULL,
	"status" text NOT NULL,
	"price_id" text,
	"current_period_end" timestamp with time zone,
	"cancel_at_period_end" boolean DEFAULT false NOT NULL,
	"next_plan" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "usage_counters" (
	"user_id" text NOT NULL,
	"key" text NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "usage_counters_pk" PRIMARY KEY("user_id","key")
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" text PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"stripe_customer_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone,
	"trial_ends_at" timestamp with time zone,
	"email_with_push" boolean DEFAULT false NOT NULL,
	"digest_hour" integer DEFAULT 8 NOT NULL,
	"timezone" text DEFAULT 'America/New_York' NOT NULL,
	"quiet_start" integer DEFAULT 22 NOT NULL,
	"quiet_end" integer DEFAULT 8 NOT NULL,
	"free_instant_used_at" timestamp with time zone,
	"push_stopped_notified_at" timestamp with time zone,
	"push_nudge_sent_at" timestamp with time zone,
	"share_rates" boolean DEFAULT false NOT NULL,
	"onboarded_at" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX "alert_rules_user_idx" ON "alert_rules" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "brand_aliases_kv_idx" ON "brand_aliases" USING btree ("kind","value");--> statement-breakpoint
CREATE INDEX "brand_aliases_brand_idx" ON "brand_aliases" USING btree ("brand_id");--> statement-breakpoint
CREATE UNIQUE INDEX "brand_signals_url_idx" ON "brand_signals" USING btree ("brand_id","url");--> statement-breakpoint
CREATE INDEX "brand_signals_obs_idx" ON "brand_signals" USING btree ("observed_at");--> statement-breakpoint
CREATE UNIQUE INDEX "brands_slug_idx" ON "brands" USING btree ("slug");--> statement-breakpoint
CREATE UNIQUE INDEX "brands_domain_idx" ON "brands" USING btree ("domain");--> statement-breakpoint
CREATE INDEX "brands_seen_idx" ON "brands" USING btree ("last_seen_at");--> statement-breakpoint
CREATE INDEX "brands_s90_idx" ON "brands" USING btree ("sponsorships_90d");--> statement-breakpoint
CREATE UNIQUE INDEX "content_items_creator_ext_idx" ON "content_items" USING btree ("creator_id","external_id");--> statement-breakpoint
CREATE INDEX "content_items_published_idx" ON "content_items" USING btree ("published_at");--> statement-breakpoint
CREATE UNIQUE INDEX "creator_programs_url_idx" ON "creator_programs" USING btree ("url");--> statement-breakpoint
CREATE UNIQUE INDEX "creator_programs_slug_idx" ON "creator_programs" USING btree ("slug");--> statement-breakpoint
CREATE INDEX "creator_programs_brand_idx" ON "creator_programs" USING btree ("brand_id");--> statement-breakpoint
CREATE INDEX "creator_programs_check_idx" ON "creator_programs" USING btree ("next_check_at");--> statement-breakpoint
CREATE UNIQUE INDEX "creators_platform_ext_idx" ON "creators" USING btree ("platform","external_id");--> statement-breakpoint
CREATE UNIQUE INDEX "creators_slug_idx" ON "creators" USING btree ("slug");--> statement-breakpoint
CREATE INDEX "creators_poll_idx" ON "creators" USING btree ("tracked","next_poll_at");--> statement-breakpoint
CREATE INDEX "deals_user_idx" ON "deals" USING btree ("user_id","updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "digests_user_period_idx" ON "digests" USING btree ("user_id","cadence","period_key");--> statement-breakpoint
CREATE INDEX "domain_candidates_status_idx" ON "domain_candidates" USING btree ("status","seen");--> statement-breakpoint
CREATE INDEX "error_groups_last_idx" ON "error_groups" USING btree ("last_seen_at");--> statement-breakpoint
CREATE INDEX "follows_target_idx" ON "follows" USING btree ("target_type","target_id");--> statement-breakpoint
CREATE INDEX "inbox_received_idx" ON "inbox_messages" USING btree ("received_at");--> statement-breakpoint
CREATE INDEX "ingest_runs_stage_idx" ON "ingest_runs" USING btree ("stage","started_at");--> statement-breakpoint
CREATE UNIQUE INDEX "intel_events_dedupe_idx" ON "intel_events" USING btree ("dedupe_key");--> statement-breakpoint
CREATE INDEX "intel_events_detected_idx" ON "intel_events" USING btree ("detected_at");--> statement-breakpoint
CREATE INDEX "intel_events_brand_idx" ON "intel_events" USING btree ("brand_id","occurred_at");--> statement-breakpoint
CREATE INDEX "intel_events_dispatch_idx" ON "intel_events" USING btree ("dispatched_at");--> statement-breakpoint
CREATE UNIQUE INDEX "matches_user_event_idx" ON "matches" USING btree ("user_id","event_id");--> statement-breakpoint
CREATE INDEX "matches_user_created_idx" ON "matches" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "matches_due_idx" ON "matches" USING btree ("state","mode","due_at");--> statement-breakpoint
CREATE INDEX "notifications_user_idx" ON "notifications" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "notifications_match_idx" ON "notifications" USING btree ("match_id");--> statement-breakpoint
CREATE INDEX "ops_log_at_idx" ON "ops_log" USING btree ("at");--> statement-breakpoint
CREATE INDEX "profiles_user_idx" ON "profiles" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "program_changes_program_idx" ON "program_changes" USING btree ("program_id","changed_at");--> statement-breakpoint
CREATE UNIQUE INDEX "push_subscriptions_endpoint_idx" ON "push_subscriptions" USING btree ("endpoint");--> statement-breakpoint
CREATE INDEX "push_subscriptions_user_idx" ON "push_subscriptions" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sponsorships_brand_item_idx" ON "sponsorships" USING btree ("brand_id","content_item_id");--> statement-breakpoint
CREATE INDEX "sponsorships_brand_obs_idx" ON "sponsorships" USING btree ("brand_id","observed_at");--> statement-breakpoint
CREATE INDEX "sponsorships_creator_obs_idx" ON "sponsorships" USING btree ("creator_id","observed_at");--> statement-breakpoint
CREATE INDEX "sponsorships_detected_idx" ON "sponsorships" USING btree ("detected_at");--> statement-breakpoint
CREATE INDEX "sponsorships_obs_idx" ON "sponsorships" USING btree ("observed_at");--> statement-breakpoint
CREATE INDEX "subscriptions_user_idx" ON "subscriptions" USING btree ("user_id");