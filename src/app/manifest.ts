import type { MetadataRoute } from "next";
import { THEME_COLORS } from "@/lib/theme";
import { BRAND_SHORT } from "@/content/brand";

/**
 * Installable web app (served at /manifest.webmanifest). Safari only allows Web Push for a site added to the Home
 * Screen with `display: standalone`. Static: no cookies, no database.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "PatronWire",
    short_name: "PatronWire",
    description: BRAND_SHORT,
    id: "/",
    start_url: "/dashboard?from=app",
    scope: "/",
    display: "standalone",
    orientation: "portrait",
    background_color: THEME_COLORS.light,
    theme_color: THEME_COLORS.light,
    categories: ["business", "productivity"],
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
      { src: "/icons/icon-mono.svg", sizes: "any", type: "image/svg+xml", purpose: "monochrome" },
    ],
    shortcuts: [
      { name: "Inbox", url: "/dashboard?tab=inbox&from=app", icons: [{ src: "/icons/icon-192.png", sizes: "192x192" }] },
      { name: "Alert rules", url: "/dashboard?tab=rules&from=app", icons: [{ src: "/icons/icon-192.png", sizes: "192x192" }] },
      { name: "Deals", url: "/dashboard?tab=deals&from=app", icons: [{ src: "/icons/icon-192.png", sizes: "192x192" }] },
    ],
  };
}
