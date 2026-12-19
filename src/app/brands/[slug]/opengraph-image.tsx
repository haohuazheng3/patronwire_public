/**
 * Per-brand social card: the brand's logo (fetched once, inlined; monogram when missing or unsupported), a tint
 * derived from its domain, and the counts from its public profile. Read from the object store, never Neon.
 */
import { ImageResponse } from "next/og";
import { getBrand } from "@/lib/public/data";
import { fmtInt, hueOf, initials, safeHref } from "@/lib/public/format";

export const revalidate = 86400;
export const alt = "Brand sponsorships on PatronWire";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";
export async function generateStaticParams() {
  return [];
}

const LOGO_TYPES = ["image/png", "image/jpeg", "image/svg+xml", "image/gif"];

/** The logo as a data URL, or null (timeout, too big, an image type the renderer can't draw). */
async function logoData(url: string | null): Promise<string | null> {
  const href = safeHref(url);
  if (!href) return null;
  try {
    const res = await fetch(href, { signal: AbortSignal.timeout(3000), headers: { "user-agent": "PatronWireBot/1.0 (+https://patronwire.com/bot)" } });
    if (!res.ok) return null;
    const type = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    if (!LOGO_TYPES.includes(type)) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength > 512_000) return null;
    return `data:${type};base64,${buf.toString("base64")}`;
  } catch {
    return null;
  }
}

export default async function BrandOg({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const p = await getBrand(slug);
  const name = p?.brand.name ?? "Brand";
  const domain = p?.brand.domain ?? "";
  const hue = hueOf(domain || name);
  const logo = await logoData(p?.brand.logoUrl ?? null);
  const stats = p
    ? [
        { label: "sponsorships · 90 days", value: p.brand.sponsorships90d },
        { label: "creators · 90 days", value: p.brand.creators90d },
        { label: "all time", value: p.brand.sponsorshipsAll },
      ].filter((s) => s.value > 0)
    : [];

  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: 64,
          background: `radial-gradient(120% 90% at 100% 0%, hsl(${hue} 70% 90%) 0%, #f5f3ee 55%, #efebe3 100%)`,
          color: "#17140f",
          fontFamily: "sans-serif",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 14, fontSize: 30, fontWeight: 700 }}>
          <svg width="44" height="44" viewBox="0 0 32 32">
            <rect width="32" height="32" rx="9" fill="#17140f" />
            <rect x="6.5" y="14.25" width="8" height="3.5" rx="1.75" fill="#fbfaf7" />
            <circle cx="21.25" cy="16" r="5.25" fill="#f2542d" />
          </svg>
          PatronWire
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 36 }}>
          {logo ? (
             
            <img src={logo} width={150} height={150} alt="" style={{ borderRadius: 36, background: "#ffffff", padding: 18, objectFit: "contain", border: "1px solid rgba(23,20,15,.08)" }} />
          ) : (
            <div
              style={{
                width: 150,
                height: 150,
                borderRadius: 36,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                fontSize: 64,
                fontWeight: 700,
                color: `hsl(${hue} 45% 28%)`,
                background: `linear-gradient(150deg, hsl(${hue} 70% 94%), hsl(${(hue + 30) % 360} 60% 84%))`,
              }}
            >
              {initials(name)}
            </div>
          )}
          <div style={{ display: "flex", flexDirection: "column", maxWidth: 820 }}>
            <div style={{ fontSize: 76, fontWeight: 700, letterSpacing: -2, lineHeight: 1.02 }}>{name}</div>
            <div style={{ fontSize: 36, color: "#4a453d", marginTop: 12 }}>sponsorships — who it pays, with the evidence</div>
          </div>
        </div>
        <div style={{ display: "flex", gap: 48, fontSize: 28, color: "#4a453d" }}>
          {stats.length > 0 ? (
            stats.map((s) => (
              <div key={s.label} style={{ display: "flex", alignItems: "baseline", gap: 12 }}>
                <span style={{ fontSize: 52, fontWeight: 700, color: "#17140f" }}>{fmtInt(s.value)}</span>
                <span>{s.label}</span>
              </div>
            ))
          ) : (
            <span>{domain ? `${domain} · ` : ""}patronwire.com</span>
          )}
        </div>
      </div>
    ),
    size,
  );
}
