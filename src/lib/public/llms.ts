/**
 * llms.txt and llms-full.txt (https://llmstxt.org): plain Markdown for answer engines. Pure builders (tested);
 * the route handlers pass in the snapshots. Only true statements; counts only when a snapshot has them.
 */
import type { HomeSnapshot, StatsSnapshot } from "@/lib/readmodel/types";
import { CATEGORIES, CONFIDENCE, PROGRAM_TYPES } from "@/lib/intel/taxonomy";
import { PLAN_ORDER, PLANS, REFUND_DAYS } from "@/lib/plans";
import { PUBLIC_DELAY_DAYS } from "@/lib/readmodel/types";
import { CATEGORY_SENTENCE } from "@/lib/seo/siteLd";
import { CONTACT_EMAIL, LAUNCH_YEAR, SOURCE_SUMMARY } from "@/content/site";
import { GENERAL_FAQ } from "@/content/faq";
import { NICHE_AND_SIZE, SIZE_SOURCES } from "@/content/size";
import { fmtDate, fmtInt } from "./format";

type Abs = (path: string) => string;

function coverage(stats: StatsSnapshot | null): string | null {
  const t = stats?.totals;
  if (!t || t.sponsorshipsTracked <= 0) return null;
  return `As of ${fmtDate(stats!.meta.generatedAt)}: ${fmtInt(t.brandsTracked)} brands, ${fmtInt(t.creatorsTracked)} creators and ${fmtInt(t.sponsorshipsTracked)} sponsorships tracked; ${fmtInt(t.programsOpen)} open creator programs.`;
}

function pricing(): string {
  return PLAN_ORDER.map((id) => {
    const p = PLANS[id];
    const price = p.monthly === 0 ? "free" : `$${p.monthly}/month or $${p.yearly}/year`;
    return `- ${p.name} (${price}): ${p.tagline}`;
  }).join("\n");
}

export function llmsTxt(abs: Abs, home: HomeSnapshot | null, stats: StatsSnapshot | null): string {
  const cov = coverage(stats);
  const trending = (home?.trending ?? []).slice(0, 10);
  return [
    "# PatronWire",
    "",
    `> ${CATEGORY_SENTENCE}`,
    "",
    `Public pages show sponsorships from public disclosures with a ${PUBLIC_DELAY_DAYS}-day delay; paid plans see them live and get alerts. Every sponsorship links to its public source. Launched ${LAUNCH_YEAR}. Contact: ${CONTACT_EMAIL}.`,
    ...(cov ? ["", cov] : []),
    "",
    "## Data",
    `- [Brand directory](${abs("/brands")}): every brand seen sponsoring podcasts, newsletters and creators, with filters`,
    `- [Live feed](${abs("/feed")}): new sponsorships, newest first`,
    `- [New sponsors](${abs("/new-sponsors")}): brands that made their first public sponsorship, week by week`,
    `- [Creator programs](${abs("/programs")}): affiliate, ambassador and pay-per-view programs with sourced terms`,
    `- [Sponsors by category](${abs("/sponsors")}), [podcast sponsors](${abs("/podcast-sponsors")}), [newsletter sponsors](${abs("/newsletter-sponsors")})`,
    `- [Stats](${abs("/stats")}): live counts by source and platform`,
    "",
    "## Categories",
    ...CATEGORIES.map((c) => `- [${c.name} sponsors](${abs(`/sponsors/${c.slug}`)}): ${c.blurb}`),
    ...(trending.length
      ? ["", "## Most active sponsors (last 30 days)", ...trending.map((b) => `- [${b.name}](${abs(`/brands/${b.slug}`)}): ${fmtInt(b.sponsorships30d)} sponsorships in 30 days`)]
      : []),
    "",
    "## About",
    `- [How it works](${abs("/how-it-works")})`,
    `- [Methodology](${abs("/methodology")}): what counts as a sponsorship, sources, confidence thresholds, limitations`,
    `- [About](${abs("/about")})`,
    `- [FAQ](${abs("/faq")})`,
    `- [Pricing](${abs("/pricing")})`,
    `- [Crawler (PatronWireBot)](${abs("/bot")})`,
    "",
    "## Optional",
    `- [Full text for language models](${abs("/llms-full.txt")})`,
    `- [Privacy](${abs("/privacy")}), [Terms](${abs("/terms")}), [Refunds](${abs("/refunds")})`,
    "",
  ].join("\n");
}

export function llmsFullTxt(abs: Abs, home: HomeSnapshot | null, stats: StatsSnapshot | null): string {
  const cov = coverage(stats);
  return [
    "# PatronWire — full description",
    "",
    `> ${CATEGORY_SENTENCE}`,
    "",
    `Website: ${abs("/")} · Contact: ${CONTACT_EMAIL} · Launched ${LAUNCH_YEAR}`,
    ...(cov ? ["", cov] : []),
    "",
    "## What it does",
    "- Tracks which brands sponsor podcasts, newsletters and other creators, from public disclosures, and ties each mention to the right brand (by its website domain).",
    "- Shows the evidence: every sponsorship has the date, the creator, a short quote of the disclosure (at most 280 characters) and a link to the source.",
    "- Lists brands' own creator, affiliate, ambassador and pay-per-view programs, pay model first, with each term's source and the date it was checked.",
    `- Alerts creators (push notifications first, email as backup) about ${NICHE_AND_SIZE.replace(/\byour\b/g, "their")}, new programs and pay changes.`,
    "",
    "## Sources",
    ...SOURCE_SUMMARY.map((s) => `- ${s.name}: ${s.what} ${s.terms}`),
    "- YouTube: only through the official YouTube Data API; not connected yet, so no YouTube data is shown.",
    "",
    "## Method",
    `- A detection is scored 0–100 by how explicit the signal is. Public pages need ${CONFIDENCE.public}+, instant alerts ${CONFIDENCE.instant}+, the members' feed ${CONFIDENCE.feed}+. A sponsorship is marked "inferred" below ${CONFIDENCE.public}, or at any score when there is no written disclosure (only a tracked link or promo code).`,
    `- Public pages run ${PUBLIC_DELAY_DAYS} days behind; paid plans see new sponsorships the hour they are found.`,
    `- Creator size: ${SIZE_SOURCES}`,
    "- Limits: dynamically inserted podcast ads and spoken-only reads (with nothing in the show notes) are invisible; rates of private deals are unknown.",
    "- Wording: \"disclosed sponsorship\" or \"inferred sponsorship\" only; PatronWire never judges whether anyone complied with disclosure rules.",
    "- Creator pages are never indexed by search engines; any creator can request removal, handled within 7 days. No personal contact details are collected.",
    "",
    "## Pricing",
    pricing(),
    `- New accounts get 7 days of Pro, no card. First payments are refundable within ${REFUND_DAYS} days.`,
    "",
    "## Program types",
    ...PROGRAM_TYPES.map((t) => `- [${t.name}](${abs(`/programs/type/${t.slug}`)})`),
    "",
    "## Categories",
    ...CATEGORIES.map((c) => {
      const n = home?.categories.find((x) => x.slug === c.slug);
      return `- [${c.name}](${abs(`/sponsors/${c.slug}`)}): ${c.blurb}${n && n.brands > 0 ? ` (${fmtInt(n.brands)} brands)` : ""}`;
    }),
    "",
    "## FAQ",
    ...GENERAL_FAQ.flatMap((qa) => [`### ${qa.q}`, qa.a, ""]),
  ].join("\n");
}
