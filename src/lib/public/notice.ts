/**
 * Text for the home page's illustrative alert. Built from a real public sponsorship when the snapshot has one
 * (preferring a creator under 100k — the alert creators care about most); otherwise a generic, labelled example.
 */
import type { BrandCard, SponsorshipRow } from "@/lib/readmodel/types";
import { bandName, categoryName, platformLabel } from "./format";

export interface NoticeText {
  title: string;
  body: string;
  example: boolean;
}

export const EXAMPLE_NOTICE: NoticeText = {
  title: "New sponsor in your niche",
  body: "A brand that hadn't sponsored anyone before just paid a podcast in your niche. Tap for the evidence and where to pitch.",
  example: true,
};

export function buildNotice(recent: SponsorshipRow[], newBrands: BrandCard[]): NoticeText {
  const small = recent.find((r) => r.creator.audienceBand === "nano" || r.creator.audienceBand === "micro");
  const row = small ?? recent[0];
  if (row) {
    const size = row.creator.audienceBand !== "unknown" ? ` (${bandName(row.creator.audienceBand).toLowerCase()})` : "";
    return {
      title: `${row.brand.name} sponsored ${row.creator.title}`,
      body: `${platformLabel(row.creator.platform)}${size}. Follow ${row.brand.name} to hear about its next sponsorship first.`,
      example: false,
    };
  }
  const nb = newBrands[0];
  if (nb) {
    const cat = nb.categories[0] ? ` in ${categoryName(nb.categories[0])}` : "";
    return { title: `New sponsor: ${nb.name}`, body: `${nb.name} just started sponsoring creators${cat}. Tap for the evidence.`, example: false };
  }
  return EXAMPLE_NOTICE;
}
