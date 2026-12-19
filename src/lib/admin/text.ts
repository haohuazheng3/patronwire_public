/** Small pure text helpers shared by admin server code and admin client components (no dependencies). */

/** "Notion Labs" → "notion-labs"; accents folded, everything else becomes a dash. */
export function slugify(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80)
    .replace(/-+$/g, "");
}

/** A first guess at a brand name from its domain: "notion.so" → "Notion", "get-ground.co.uk" → "Get Ground". */
export function nameFromDomain(domain: string): string {
  const label = domain.toLowerCase().split(".")[0] ?? domain;
  return label
    .split(/[-_]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

/**
 * The PatronWire page an opt-out request points at, when it is one of ours: /creators/<slug> or /brands/<slug>.
 * Anything else (the creator's own site, a feed URL) is handled by hand.
 */
export function ownPageTarget(url: string, siteHost = "patronwire.com"): { type: "creator" | "brand"; slug: string } | null {
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    return null;
  }
  const host = u.hostname.replace(/^www\./, "");
  if (host !== siteHost.replace(/^www\./, "")) return null;
  const m = u.pathname.match(/^\/(creators|brands)\/([a-z0-9]+(?:-[a-z0-9]+)*)\/?$/);
  if (!m) return null;
  return { type: m[1] === "creators" ? "creator" : "brand", slug: m[2] };
}
