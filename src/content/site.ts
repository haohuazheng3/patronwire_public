/**
 * Site-wide copy facts used by several pages (about, llms.txt, home). Only true statements: no user counts, no
 * coverage numbers that are not read from a snapshot at render time.
 */
import { PLANS, REFUND_DAYS } from "@/lib/plans";

export const CONTACT_EMAIL = "contact@patronwire.com";
export const LAUNCH_YEAR = 2026;
/** Last substantive edit of the legal pages (privacy, terms, cookies, refunds). Update when their text changes. */
export const LEGAL_UPDATED = "2026-12-19";
/** Last edit of the static explainer pages (about, methodology, how it works, faq, bot). */
export const CONTENT_UPDATED = "2026-12-19";

export const PRICE_FROM = PLANS.scout.monthly;
export const REFUND_WINDOW_DAYS = REFUND_DAYS;

export const PROMISE = "See which brands sponsor creators like you — and get alerted the day they start.";

/** What we read, in plain words (methodology, about, llms.txt). Keep in step with the ingest module's sources. */
export const SOURCE_SUMMARY: { name: string; what: string; terms: string }[] = [
  {
    name: "Podcast RSS feeds",
    what: "Show notes in public podcast RSS feeds: sponsor sections, disclosed ad reads, sponsor links and promo codes.",
    terms: "RSS is published for automated reading. We read each feed politely, within robots.txt, and keep only short facts and a link back.",
  },
  {
    name: "Newsletter archives",
    what: "Public archives and RSS feeds of newsletters: “presented by” and “sponsored by” blocks, and paid UTM links.",
    terms: "Substack is read only through its RSS feeds. Other platforms through their public RSS feeds or sitemaps, where robots.txt allows.",
  },
  {
    name: "Brand creator-program pages",
    what: "Brands' own public creator, affiliate, ambassador and partner pages: pay model, rates, requirements and how to apply.",
    terms: "Public company pages, fetched politely within robots.txt. Every term links to the page it came from, with the date we checked it.",
  },
  {
    name: "Pay-per-view campaign listings",
    what: "Public campaign and marketplace listings that pay creators per view or per sale.",
    terms: "Only marketplaces whose robots.txt and terms allow it. We store facts and link back.",
  },
  {
    name: "Public job boards",
    what: "Job posts for influencer, creator or partnerships marketing on brands' public Greenhouse, Lever and Ashby boards — a sign that a brand is about to spend.",
    terms: "The public job-board APIs those providers publish for this purpose.",
  },
];
