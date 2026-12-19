/**
 * The general FAQ (/faq, with FAQPage JSON-LD; the home page shows a teaser without structured data).
 * Answer-first: the first sentence answers the question. Every claim here must stay true for the product as built.
 */
import { PLANS, REFUND_DAYS } from "@/lib/plans";
import { CONFIDENCE } from "@/lib/intel/taxonomy";
import { PUBLIC_DELAY_DAYS } from "@/lib/readmodel/types";
import type { Qa } from "@/lib/seo/jsonld";
import { NICHE_AND_SIZE, SIZE_SOURCES } from "./size";

export const GENERAL_FAQ: Qa[] = [
  {
    q: "What is PatronWire?",
    a: `PatronWire is a sponsorship intelligence service for independent creators. It tracks which brands sponsor podcasts, newsletters and other creators, shows the public evidence for each sponsorship, and alerts you to ${NICHE_AND_SIZE}.`,
  },
  {
    q: "Where does the data come from?",
    a: "Only from public sources: podcast show notes in public RSS feeds, newsletter archives, brands' own creator and affiliate program pages, public pay-per-view campaign listings and public job boards. Every sponsorship links to the page it came from. We don't buy data, scrape logged-in pages or use YouTube data outside the official API.",
  },
  {
    q: "How do you decide something is a sponsorship?",
    a: `A detector scores each mention from 0 to 100 using disclosure phrases (“sponsored by”, “brought to you by”), sponsor links, paid UTM tags and promo codes. Public pages show mentions scoring ${CONFIDENCE.public} or more, and label the ones without a written disclosure (only a sponsor link or code) “inferred”; members also see lower-scoring ones from ${CONFIDENCE.feed}, labelled “inferred” too. The methodology page explains the rules and their limits.`,
  },
  {
    q: "Is the public data delayed?",
    a: `Yes. Public pages and the free plan show sponsorships ${PUBLIC_DELAY_DAYS} days after the content was published. Paid plans see them as soon as we detect them and can get an instant alert.`,
  },
  {
    q: "How do alerts work?",
    a: "Follow a brand or a creator, or save a rule such as “AI tools sponsoring podcasts”. When something matches, we send a push notification to your phone or desktop (install the web app), with email as the fallback. The free plan sends a weekly digest; paid plans send daily or instant alerts.",
  },
  {
    q: "Can alerts match creators my size?",
    a: `Only where a creator's size is known from a public signal. ${SIZE_SOURCES} Rules always match on niche, platform and the brands you follow; a size filter narrows them to creators whose size we know.`,
  },
  {
    q: "How much does it cost?",
    a: `There is a free plan. Paid plans are Scout at $${PLANS.scout.monthly} a month, Pro at $${PLANS.pro.monthly} and Studio at $${PLANS.studio.monthly}, or $${PLANS.scout.yearly}, $${PLANS.pro.yearly} and $${PLANS.studio.yearly} a year. New accounts get 7 days of Pro without a card, then move to Free unless they choose a plan.`,
  },
  {
    q: "Can I get a refund?",
    a: `Yes. If you're not happy with your first payment, ask within ${REFUND_DAYS} days and we refund it in full. You can cancel any time; your plan runs to the end of the period you paid for.`,
  },
  {
    q: "Do you show creators' personal contact details?",
    a: "No. We never collect a person's email address. For brands we show only a role address the brand publishes itself for partnerships (such as partnerships@), and only to paid members.",
  },
  {
    q: "I'm a creator listed on PatronWire. Can I be removed?",
    a: "Yes. Creator pages are never indexed by search engines, and you can ask us to remove your show or any single entry through the removal form. We process requests within 7 days.",
  },
  {
    q: "Do you cover YouTube?",
    a: "Not yet. When we add YouTube, we'll use only the official YouTube Data API — no scraping, transcripts or third-party YouTube datasets — and YouTube-derived counts stay off public pages until that use is approved under the YouTube API policies.",
  },
];
