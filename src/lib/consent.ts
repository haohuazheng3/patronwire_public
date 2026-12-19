/**
 * Where analytics need opt-in consent. FlowGlance (the only analytics) waits for "Accept" in the EU, the EEA, the UK
 * and Switzerland, and wherever we can't place the visitor; everywhere else it runs by default and the footer's
 * "Do not track me" turns it off. A Global Privacy Control signal counts as "Do not track me".
 *
 * Placing the visitor: the browser's IANA time zone, read on the device — no request, no IP lookup, no function call
 * (PickupChecker asked a /api/geo route; here that would be one Vercel invocation per new visitor). The mapping is
 * deliberately wide: every Europe/* zone (including non-EU ones), the Atlantic islands of EU/EEA states, Cyprus,
 * Ceuta, Svalbard and the EU's overseas regions ask first; an unknown or generic zone (UTC, Etc/*) asks too.
 */

/** Zones outside Europe/* that belong to an EU/EEA state, the UK or Switzerland. */
export const OPT_IN_ZONES = new Set([
  "Atlantic/Reykjavik", "Atlantic/Canary", "Atlantic/Madeira", "Atlantic/Azores", "Atlantic/Faroe", "Atlantic/Jan_Mayen",
  "Arctic/Longyearbyen", "Africa/Ceuta", "Asia/Nicosia", "Asia/Famagusta",
  // EU outermost regions (French overseas departments)
  "America/Guadeloupe", "America/Martinique", "America/Cayenne", "America/Marigot", "America/St_Barthelemy",
  "Indian/Reunion", "Indian/Mayotte",
  // UK zone aliases
  "GB", "GB-Eire", "Eire", "WET", "CET", "MET", "EET",
]);

export function consentRequiredForTimeZone(tz: string | null | undefined): boolean {
  const z = (tz ?? "").trim();
  if (!z || z === "UTC" || z === "GMT" || z === "Factory" || z.startsWith("Etc/")) return true; // can't place: ask
  return z.startsWith("Europe/") || OPT_IN_ZONES.has(z);
}

/** The visitor's choice: "granted" (Accept / Turn on) or "declined" (Decline / Do not track me). */
export const CONSENT_COOKIE = "pw_consent";
export const CHOICE_DAYS = 180;

export type Choice = "granted" | "declined";
export type Region = "ask" | "default";

export function choiceFrom(cookie: string): Choice | null {
  const m = cookie.match(/(?:^|;\s*)pw_consent=(granted|declined)(?:;|$)/);
  return m ? (m[1] as Choice) : null;
}

export function regionFor(tz: string | null | undefined): Region {
  return consentRequiredForTimeZone(tz) ? "ask" : "default";
}

/**
 * Whether FlowGlance may run, or null while we still have to ask. An explicit choice always wins; a Global Privacy
 * Control signal counts as "Do not track me"; otherwise the region decides.
 */
export function analyticsAllowed(choice: Choice | null, region: Region, gpc: boolean): boolean | null {
  if (choice) return choice === "granted";
  if (gpc) return false;
  return region === "default" ? true : null;
}
