/**
 * Site-wide copy facts used by several pages (about, llms.txt, home). Only true statements: no user counts, no
 * coverage numbers that are not read from a snapshot at render time.
 */
import { PLANS, REFUND_DAYS, REVERSE_TRIAL_DAYS } from "@/lib/plans";

export const CONTACT_EMAIL = "contact@patronwire.com";
export const LAUNCH_YEAR = 2026;
/** Last substantive edit of the legal pages (privacy, terms, cookies, refunds). Update when their text changes. */
export const LEGAL_UPDATED = "2026-12-20";
/** Last edit of the static explainer pages (about, methodology, how it works, faq, bot). */
export const CONTENT_UPDATED = "2026-12-20";

export const PRICE_FROM = PLANS.scout.monthly;
export const REFUND_WINDOW_DAYS = REFUND_DAYS;
export const TRIAL_DAYS = REVERSE_TRIAL_DAYS;

export const PROMISE = "See which brands sponsor creators like you — and get alerted the day they start.";

/** Who runs the site, as the About page states it. No legal entity is named because none is on record here. */
export const OPERATOR = "PatronWire, an independent product.";

/** Shown next to the contact form and after a message is sent. */
export const CONTACT_REPLY_PROMISE = `We reply from ${CONTACT_EMAIL}, usually within two working days.`;

/**
 * How often we read each kind of source, in one sentence. Keep in step with the stages in lib/intel/run.ts:
 * the hourly cycle polls podcast and newsletter feeds and per-view campaign listings, the daily cycle re-checks
 * program pages, the weekly cycle reads job boards.
 */
export const SOURCE_CADENCE =
  "Podcast and newsletter feeds and pay-per-view campaign listings are read in hourly runs, brands' program pages in a daily run, and hiring signals in a weekly run.";

/**
 * What we read, in plain words (methodology, about, llms.txt). Keep in step with the ingest module's sources;
 * `cadence` follows lib/intel/run.ts and the per-feed schedule in lib/intel/feedPoll.ts (nextPollDelay).
 */
export const SOURCE_SUMMARY: { name: string; what: string; terms: string; cadence: string }[] = [
  {
    name: "Podcast RSS feeds",
    what: "Show notes in public podcast RSS feeds: sponsor sections, disclosed ad reads, sponsor links and promo codes.",
    terms: "RSS is published for automated reading. We read each feed politely, within robots.txt, and keep only short facts and a link back.",
    cadence:
      "A run every hour reads the feeds that are due. How often a feed is due depends on how often it publishes: roughly every 2 to 6 hours for daily shows, every 12 to 24 hours for weekly ones, every 2 days for slower ones, and once a week for feeds with nothing new in 60 days.",
  },
  {
    name: "Newsletter archives",
    what: "Public archives and RSS feeds of newsletters: “presented by” and “sponsored by” blocks, and paid UTM links.",
    terms: "Substack is read only through its RSS feeds. Other platforms through their public RSS feeds or sitemaps, where robots.txt allows.",
    cadence: "The same hourly run and the same per-feed schedule as podcast feeds.",
  },
  {
    name: "Brand creator-program pages",
    what: "Brands' own public creator, affiliate, ambassador and partner pages: pay model, rates, requirements and how to apply.",
    terms: "Public company pages, fetched politely within robots.txt. Every term links to the page it came from, with the date we checked it.",
    cadence: "A daily run re-checks every known program page (a page that keeps failing is retried less often). A weekly run looks for program pages on brands that don't have one yet.",
  },
  {
    name: "Pay-per-view campaign listings",
    what: "Public campaign and marketplace listings that pay creators per view or per sale.",
    terms: "Only marketplaces whose robots.txt and terms allow it. We store facts and link back.",
    cadence: "Per-view campaign listings in the hourly run; the per-sale program marketplace in the daily run.",
  },
  {
    name: "Public job boards",
    what: "Job posts for influencer, creator or partnerships marketing on brands' public Greenhouse, Lever and Ashby boards — a sign that a brand is about to spend.",
    terms: "The public job-board APIs those providers publish for this purpose.",
    cadence: "A weekly run, a batch of brands each time, so a single brand's board is read less often than weekly.",
  },
];
