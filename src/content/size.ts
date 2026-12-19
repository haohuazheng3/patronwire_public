/**
 * How we talk about creator size, in one place. Product decision (2026-12): a creator's audience band comes only from a
 * published audience count — a YouTube channel's public subscriber count once the YouTube API is connected. Chart ranks
 * are not converted into sizes (a rank says nothing about how many people listen), and podcasts and newsletters rarely
 * publish counts, so today nearly every creator's size is "unknown". A creator of unknown size never matches a
 * size-based alert. So no page may promise size matching beyond that: the niche is always matched, size only where a
 * public count exists.
 */

/** The promise, in a phrase: "alerts you to brands paying creators in your niche — and, where …, at your size". */
export const NICHE_AND_SIZE = "brands paying creators in your niche — and, where public size signals exist, at your size";

/** Where sizes come from, for the methodology, FAQ and how-it-works. */
export const SIZE_SOURCES =
  "Creator size comes only from a published audience count — for YouTube channels, the public subscriber count, once our YouTube connection is live. Podcasts and newsletters rarely publish their audience, and we don't turn chart ranks into guesses, so most of them show as size unknown. A creator of unknown size never matches a size-based alert or filter — we don't guess.";

/**
 * Overrides for event-kind copy shown on public pages, where the shared taxonomy's wording promises more than the
 * data gives. taxonomy.ts now uses the same name; this override keeps the public pages' fuller description.
 */
export const PUBLIC_EVENT_COPY: Partial<Record<string, { name: string; describe: string }>> = {
  small_creator: {
    name: "Pays creators under 100k",
    describe: "A brand in your niche sponsors a creator with a known audience under 100k — known only where the creator's audience count is public (today, rarely outside YouTube).",
  },
};
