/**
 * The general FAQ (/faq, with FAQPage JSON-LD; the home page shows a teaser without structured data).
 * Answer-first: the first sentence answers the question. Every claim here must stay true for the product as built:
 * prices, limits and day counts are read from lib/plans.ts, never typed in.
 */
import { PLANS, REFUND_DAYS, REVERSE_TRIAL_DAYS } from "@/lib/plans";
import { CONFIDENCE } from "@/lib/intel/taxonomy";
import { PUBLIC_DELAY_DAYS } from "@/lib/readmodel/types";
import type { Qa } from "@/lib/seo/jsonld";
import { BRAND_ONE_LINER } from "./brand";
import { CONTACT_EMAIL, LAUNCH_YEAR, SOURCE_CADENCE } from "./site";
import { SIZE_SOURCES } from "./size";

const free = PLANS.free.limits;
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
/** "Scout at $10 a month ($100 a year), Pro at … and Studio at …" */
const PAID_PRICES = (["scout", "pro", "studio"] as const).map((id) => `${PLANS[id].name} at $${PLANS[id].monthly} a month ($${PLANS[id].yearly} a year)`);
const PAID_PRICE_LIST = `${PAID_PRICES.slice(0, -1).join(", ")} and ${PAID_PRICES[PAID_PRICES.length - 1]}`;

export const GENERAL_FAQ: Qa[] = [
  {
    q: "What is PatronWire?",
    a: `${BRAND_ONE_LINER} Public pages are free to browse; an account adds alerts, follows and a deal tracker.`,
  },
  {
    q: "Who is PatronWire for?",
    a: "Independent creators who find their own sponsors: podcasters and newsletter writers first, because those are the sources we read today, and any creator who pitches brands in the same niches, or anyone who pitches on a creator's behalf. It is most useful if you want to know which brands are already paying creators in your niche before you write to them. It is not a marketplace: we don't broker deals or take a cut of them.",
  },
  {
    q: "How much does PatronWire cost?",
    a: `There is a free plan, and three paid plans: ${PAID_PRICE_LIST}. Prices are in US dollars. New accounts get ${REVERSE_TRIAL_DAYS} days of Pro without a card, then move to Free unless they choose a plan.`,
  },
  {
    q: "Is PatronWire free?",
    a: `Yes, there is a free plan with no time limit and no card. It includes a weekly digest of new sponsors in your niche, ${plural(free.rules, "alert rule")}, ${plural(free.brandFollows, "brand")} and ${plural(free.creatorFollows, "creator")} to follow, ${plural(free.instantPerMonth, "instant alert")} a month and ${free.profileViewsPerMonth} full brand profiles a month. On the free plan, as on the public pages, a sponsorship appears ${PUBLIC_DELAY_DAYS} days after the content was published. Paid plans remove that delay and start at $${PLANS.scout.monthly} a month.`,
  },
  {
    q: "Is PatronWire legit and safe?",
    a: `PatronWire is an independent product, launched in ${LAUNCH_YEAR}. Every sponsorship we list comes from a public source and links back to it, so you can check any entry yourself. We don't sell personal data. Payments go through Stripe; we never see or store your card number. You sign in with a one-time code sent to your email. You can cancel any time from your account, your first payment is refundable within ${REFUND_DAYS} days, and you can reach us at ${CONTACT_EMAIL}.`,
  },
  {
    q: "How is PatronWire different?",
    a: "Three things. Every sponsorship is public evidence: it shows the words it was disclosed in and links to the original page, so nothing rests on our word. It is one record per brand across sources: the same brand in podcast show notes, newsletter sponsor blocks, its own program page and its job posts is merged, matched by its website. And it is built around alerts: you follow brands or save a rule for a category, and we tell you when a brand starts paying creators there. We don't estimate what a deal paid, and where we don't know something the page says so.",
  },
  {
    q: "Where does the data come from?",
    a: "Only from public sources: podcast show notes in public RSS feeds, newsletter archives, brands' own creator and affiliate program pages, public pay-per-view campaign listings and public job boards. Every sponsorship links to the page it came from. We don't buy data, scrape logged-in pages or use YouTube data outside the official API.",
  },
  {
    q: "How often is the data updated?",
    a: `It depends on the source. ${SOURCE_CADENCE} Within the hourly runs a feed is re-read as often as it publishes: every few hours for a daily show, about once a day for a weekly one. Public pages are rebuilt after each hourly run.`,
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

/** The questions the home page shows (no structured data there; the FAQ page carries it). */
const HOME_QUESTIONS = ["What is PatronWire?", "How much does PatronWire cost?", "Where does the data come from?", "Is the public data delayed?"];
export const HOME_FAQ: Qa[] = HOME_QUESTIONS.flatMap((q) => GENERAL_FAQ.filter((x) => x.q === q));
