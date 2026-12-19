/**
 * PatronWire mark: a signal arriving on a wire — a short rule and a dot, knocked out of a rounded tile.
 * Holds at 16 px (two shapes, no detail) and in one colour (`mono`: everything in currentColor, shapes cut out).
 */
export function LogoMark({ size = 28, mono = false, className }: { size?: number; mono?: boolean; className?: string }) {
  if (mono) {
    return (
      <svg width={size} height={size} viewBox="0 0 32 32" className={className} aria-hidden="true">
        <defs>
          <mask id="pw-cut">
            <rect width="32" height="32" fill="#fff" />
            <rect x="6.5" y="14.25" width="8" height="3.5" rx="1.75" fill="#000" />
            <circle cx="21.25" cy="16" r="5.25" fill="#000" />
          </mask>
        </defs>
        <rect width="32" height="32" rx="9" fill="currentColor" mask="url(#pw-cut)" />
      </svg>
    );
  }
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" className={className} aria-hidden="true">
      <rect width="32" height="32" rx="9" fill="var(--logo-tile, #17140f)" />
      <rect x="6.5" y="14.25" width="8" height="3.5" rx="1.75" fill="#fbfaf7" />
      <circle cx="21.25" cy="16" r="5.25" fill="#f2542d" />
    </svg>
  );
}

export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={className} style={{ letterSpacing: "-0.02em" }}>
      <span style={{ fontWeight: 650 }}>Patron</span>
      <span style={{ fontFamily: "var(--font-serif)", fontStyle: "italic", fontWeight: 400, fontSize: "1.08em", marginLeft: "0.02em" }}>Wire</span>
    </span>
  );
}

export function Logo({ size = 28 }: { size?: number }) {
  return (
    <span className="inline-flex items-center gap-2.5">
      <LogoMark size={size} />
      <Wordmark className="text-[1.15rem] leading-none" />
    </span>
  );
}

/** The same mark as a standalone SVG string (favicon, OG image, emails). */
export const LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="9" fill="#17140f"/><rect x="6.5" y="14.25" width="8" height="3.5" rx="1.75" fill="#fbfaf7"/><circle cx="21.25" cy="16" r="5.25" fill="#f2542d"/></svg>`;
