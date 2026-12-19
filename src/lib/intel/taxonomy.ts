/**
 * Shared vocabulary of the intelligence graph: categories (brand verticals / creator niches), platforms, audience
 * bands, sponsorship kinds and event kinds. Public URLs use the slugs (/categories/<slug>), so never rename one —
 * add a redirect in next.config.ts if you must.
 */

export interface Category {
  slug: string;
  name: string;
  /** One sentence for the category page intro (ours). */
  blurb: string;
  /** Lower-case keywords that hint a brand or a show belongs here (lib/intel/classify.ts). */
  keywords: string[];
}

export const CATEGORIES: Category[] = [
  { slug: "ai-tools", name: "AI tools", blurb: "AI assistants, writing, image, video and agent products that sponsor creators.", keywords: ["ai", "gpt", "llm", "agent", "copilot", "machine learning", "generative"] },
  { slug: "software-saas", name: "Software & SaaS", blurb: "Productivity, no-code, design and business software brands.", keywords: ["saas", "software", "app", "productivity", "workspace", "no-code", "design tool", "crm"] },
  { slug: "developer-tools", name: "Developer tools", blurb: "Hosting, databases, APIs and coding tools that pay technical creators.", keywords: ["developer", "api", "hosting", "database", "cloud", "devops", "code", "programming"] },
  { slug: "vpn-security", name: "VPN & security", blurb: "VPNs, password managers, data-removal and privacy services.", keywords: ["vpn", "password", "privacy", "security", "antivirus", "data removal", "identity"] },
  { slug: "finance-fintech", name: "Finance & fintech", blurb: "Banking, investing, budgeting, crypto-free fintech and tax products.", keywords: ["bank", "invest", "finance", "budget", "credit", "tax", "trading", "money", "card"] },
  { slug: "education-learning", name: "Education & learning", blurb: "Courses, language learning, coding schools and learning apps.", keywords: ["learn", "course", "education", "language", "class", "skill", "tutor", "school"] },
  { slug: "health-wellness", name: "Health & wellness", blurb: "Supplements, mental health, fitness apps and telehealth.", keywords: ["health", "therapy", "supplement", "vitamin", "fitness", "sleep", "mental", "wellness", "protein"] },
  { slug: "food-beverage", name: "Food & beverage", blurb: "Meal kits, coffee, snacks and drink brands.", keywords: ["meal", "coffee", "food", "snack", "drink", "tea", "kitchen", "nutrition"] },
  { slug: "beauty-personal-care", name: "Beauty & personal care", blurb: "Skincare, grooming, razors and cosmetics.", keywords: ["skin", "beauty", "razor", "grooming", "shave", "hair", "cosmetic", "fragrance"] },
  { slug: "fashion-apparel", name: "Fashion & apparel", blurb: "Clothing, shoes, underwear and accessories.", keywords: ["apparel", "clothing", "shirt", "shoes", "underwear", "fashion", "wear", "socks"] },
  { slug: "home-lifestyle", name: "Home & lifestyle", blurb: "Mattresses, furniture, home goods and subscriptions for the home.", keywords: ["mattress", "home", "furniture", "bed", "sheets", "decor", "cleaning"] },
  { slug: "consumer-tech", name: "Consumer tech & gadgets", blurb: "Phones, audio, accessories, smart home and PC hardware.", keywords: ["headphones", "phone", "laptop", "gadget", "keyboard", "monitor", "camera", "smart home", "charger"] },
  { slug: "gaming", name: "Gaming", blurb: "Games, gaming hardware and gaming services.", keywords: ["game", "gaming", "esports", "console", "steam", "mobile game", "rpg"] },
  { slug: "travel-mobility", name: "Travel & mobility", blurb: "Travel booking, eSIMs, luggage and transport.", keywords: ["travel", "esim", "flight", "hotel", "luggage", "trip", "booking"] },
  { slug: "business-services", name: "Business services", blurb: "Website builders, payroll, legal, printing and services for small businesses.", keywords: ["website builder", "domain", "payroll", "business", "ecommerce", "store", "llc", "accounting"] },
  { slug: "media-entertainment", name: "Media & entertainment", blurb: "Streaming, audiobooks, news and other media subscriptions.", keywords: ["streaming", "audiobook", "news", "music", "podcast app", "tv", "books"] },
  { slug: "creator-tools", name: "Creator tools", blurb: "Editing, music licensing, link-in-bio and other tools creators use.", keywords: ["stock music", "editing", "video editor", "thumbnail", "link in bio", "newsletter platform", "creator"] },
  { slug: "dating-social", name: "Dating & social", blurb: "Dating apps and social products.", keywords: ["dating", "social app", "friends", "match"] },
  { slug: "pets", name: "Pets", blurb: "Pet food, insurance and pet products.", keywords: ["pet", "dog", "cat", "vet"] },
  { slug: "other", name: "Other", blurb: "Brands that do not fit the categories above yet.", keywords: [] },
];

export const CATEGORY_BY_SLUG: Record<string, Category> = Object.fromEntries(CATEGORIES.map((c) => [c.slug, c]));

export type Platform = "podcast" | "newsletter" | "youtube" | "tiktok" | "instagram" | "twitch" | "blog";

export const PLATFORMS: { id: Platform; name: string; noun: string }[] = [
  { id: "podcast", name: "Podcasts", noun: "podcast" },
  { id: "newsletter", name: "Newsletters", noun: "newsletter" },
  { id: "youtube", name: "YouTube", noun: "channel" },
  { id: "tiktok", name: "TikTok", noun: "account" },
  { id: "instagram", name: "Instagram", noun: "account" },
  { id: "twitch", name: "Twitch", noun: "channel" },
  { id: "blog", name: "Blogs", noun: "blog" },
];

export const PLATFORM_NAME: Record<string, string> = Object.fromEntries(PLATFORMS.map((p) => [p.id, p.name]));

export type AudienceBand = "nano" | "micro" | "mid" | "macro" | "mega" | "unknown";

export const AUDIENCE_BANDS: { id: AudienceBand; name: string; max: number }[] = [
  { id: "nano", name: "Under 10k", max: 10_000 },
  { id: "micro", name: "10k–100k", max: 100_000 },
  { id: "mid", name: "100k–500k", max: 500_000 },
  { id: "macro", name: "500k–2M", max: 2_000_000 },
  { id: "mega", name: "2M+", max: Number.POSITIVE_INFINITY },
];

export function audienceBand(n: number | null | undefined): AudienceBand {
  if (n == null || !Number.isFinite(n) || n <= 0) return "unknown";
  for (const b of AUDIENCE_BANDS) if (n < b.max) return b.id;
  return "mega";
}

export type SponsorshipKind = "paid" | "affiliate" | "gifted" | "program" | "declared";

export const SPONSORSHIP_KIND_NAME: Record<SponsorshipKind, string> = {
  paid: "Paid sponsorship",
  affiliate: "Affiliate",
  gifted: "Gifted / product",
  program: "Creator program",
  declared: "Platform-declared paid placement",
};

export type EventKind =
  | "program_opened"
  | "campaign_new"
  | "campaign_budget_low"
  | "program_changed"
  | "program_closed"
  | "small_creator"
  | "brand_new"
  | "brand_back"
  | "brand_new_platform"
  | "sponsorship"
  | "spend_burst"
  | "hiring";

/** Minimum plan that receives an event kind at all (below it the kind is not offered in rules). */
export const EVENT_KINDS: { id: EventKind; name: string; describe: string; minPlan: "free" | "scout" | "pro" }[] = [
  { id: "program_opened", name: "Program opened", describe: "A brand opens (or reopens) a paid creator, ambassador or affiliate program you can apply to.", minPlan: "free" },
  { id: "small_creator", name: "Pays creators under 100k", describe: "A brand sponsors a creator with a public audience count under 100k in your niche — only creators whose audience count is public qualify.", minPlan: "free" },
  { id: "sponsorship", name: "New sponsorship", describe: "Any new sponsorship that matches your filters, or by a brand or creator you follow.", minPlan: "free" },
  { id: "brand_new", name: "New sponsor", describe: "A brand we have never seen sponsor anyone starts sponsoring creators.", minPlan: "scout" },
  { id: "brand_back", name: "Sponsor is back", describe: "A brand returns after 90+ days without a sponsorship.", minPlan: "scout" },
  { id: "campaign_new", name: "Pay-per-view campaign", describe: "A brand funds a new pay-per-view campaign, or adds budget to one.", minPlan: "scout" },
  { id: "campaign_budget_low", name: "Campaign budget running out", describe: "A pay-per-view campaign you follow has less than 20% of its budget left.", minPlan: "scout" },
  { id: "program_closed", name: "Program closed", describe: "A program you follow stops taking applications.", minPlan: "scout" },
  { id: "program_changed", name: "Program terms changed", describe: "A program changes its pay, commission or requirements (with before/after).", minPlan: "pro" },
  { id: "brand_new_platform", name: "New platform", describe: "A brand sponsors on a platform it has not used before.", minPlan: "pro" },
  { id: "spend_burst", name: "Spending spree", describe: "A brand sponsors several creators in a short window.", minPlan: "pro" },
  { id: "hiring", name: "Hiring for creators", describe: "A brand posts a job for influencer, creator or partnerships marketing.", minPlan: "pro" },
];

/** Confidence thresholds (0–100): instant alert, feed/digest (labelled "inferred" below public), public pages. */
export const CONFIDENCE = { instant: 75, feed: 55, public: 65 } as const;

/** Program vocabulary (shown first on every program card: people must see cash vs credits at a glance). */
export const PAY_MODEL_NAME: Record<string, string> = {
  flat_fee: "Flat fee",
  cpm: "Pay per view",
  rev_share: "Revenue share",
  cpa: "Per sale",
  cpl: "Per lead",
  product_only: "Product / credits only",
  hybrid: "Hybrid",
  unknown: "Terms not stated",
};

export const PROGRAM_KIND_NAME: Record<string, string> = {
  creator_paid: "Paid creator program",
  cpm_campaign: "Pay-per-view campaign",
  affiliate: "Affiliate program",
  ambassador: "Ambassador program",
  ugc: "UGC program",
  credits_only: "Credits program",
};

/** URL segments for /programs/type/[type]. */
export const PROGRAM_TYPES: { slug: string; name: string; payModels: string[]; kinds: string[] }[] = [
  { slug: "pay-per-view", name: "Pay-per-view campaigns", payModels: ["cpm"], kinds: ["cpm_campaign"] },
  { slug: "flat-fee", name: "Flat-fee creator programs", payModels: ["flat_fee", "hybrid"], kinds: ["creator_paid"] },
  { slug: "affiliate", name: "Affiliate programs", payModels: ["rev_share", "cpa", "cpl"], kinds: ["affiliate"] },
  { slug: "ambassador", name: "Ambassador programs", payModels: [], kinds: ["ambassador"] },
  { slug: "ugc", name: "UGC programs", payModels: [], kinds: ["ugc"] },
  { slug: "credits-only", name: "Credits-only programs", payModels: ["product_only"], kinds: ["credits_only"] },
];

export const EVENT_KIND_NAME: Record<string, string> = Object.fromEntries(EVENT_KINDS.map((e) => [e.id, e.name]));
