/**
 * What PatronWire is, in one sentence. Every place that describes the product quotes one of these two word for word:
 *  - BRAND_ONE_LINER: the home hero, the first sentence of About, the Organization JSON-LD, llms.txt and the FAQ;
 *  - BRAND_SHORT: the default and home meta description, the WebSite JSON-LD, the footer and the web app manifest.
 * The size wording follows content/size.ts: the niche is always matched, size only where a public count exists.
 */
export const BRAND_ONE_LINER =
  "PatronWire is a sponsorship intelligence service for independent creators: it tracks which brands sponsor podcasts and newsletters and which run creator programs, shows the public evidence, and alerts creators to brands paying creators in their niche — and, where public size signals exist, at their size.";

/** The same statement within a meta description's length (at most 155 characters). */
export const BRAND_SHORT =
  "PatronWire is a sponsorship intelligence service for independent creators: which brands sponsor podcasts and newsletters, the public evidence, and alerts.";
