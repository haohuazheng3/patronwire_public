"use client";
/**
 * A brand's logo as a plain <img> from its own host (no image proxy: next.config has no remotePatterns on
 * purpose). Falls back to a tinted monogram when there is no logo or it fails to load.
 */
import { useState } from "react";
import { hueOf, initials, safeHref } from "@/lib/public/format";

export function BrandLogo({ name, domain, logoUrl, size = 40, className = "" }: { name: string; domain: string; logoUrl: string | null; size?: number; className?: string }) {
  const [failed, setFailed] = useState(false);
  const src = safeHref(logoUrl);
  const hue = hueOf(domain || name);
  const radius = Math.round(size * 0.28);
  if (src && !failed) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- plain <img> by design (see above)
      <img
        src={src}
        alt={`${name} logo`}
        width={size}
        height={size}
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className={`shrink-0 bg-white object-contain ring-1 ring-line ${className}`}
        style={{ width: size, height: size, borderRadius: radius, padding: Math.round(size * 0.12) }}
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      className={`grid shrink-0 place-items-center font-semibold ${className}`}
      style={{
        width: size,
        height: size,
        borderRadius: radius,
        fontSize: Math.round(size * 0.38),
        color: `hsl(${hue} 45% 28%)`,
        background: `linear-gradient(150deg, hsl(${hue} 70% 94%), hsl(${(hue + 30) % 360} 60% 86%))`,
        boxShadow: "inset 0 0 0 1px rgba(23,20,15,.06)",
      }}
    >
      {initials(name)}
    </span>
  );
}
