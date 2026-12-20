/**
 * When the prices on the pricing page were last reviewed (ISO date, UTC). A constant, changed by hand together with
 * lib/plans.ts: it must say when a person last checked the prices, not when the site was last built.
 */
export const PRICES_UPDATED_ON = "2026-12-20";

/** "December 20, 2026". */
export function longDate(isoDay: string): string {
  const d = new Date(`${isoDay}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) throw new Error(`not a date: ${isoDay}`);
  return d.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
}

/** The line under the price table, as plain text: "Prices in USD · last updated December 20, 2026". */
export function pricesUpdatedLine(isoDay: string = PRICES_UPDATED_ON): string {
  return `Prices in USD · last updated ${longDate(isoDay)}`;
}
