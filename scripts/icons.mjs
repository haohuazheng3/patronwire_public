#!/usr/bin/env node
/**
 * Generates the PWA / notification icons in public/icons/ from the brand mark (src/components/brand/Logo.tsx
 * LOGO_SVG: a dark rounded tile, an off-white dash and a vermilion dot). Run after changing the mark:
 *
 *   node scripts/icons.mjs
 *
 * Uses next/og (bundled with Next, no extra dependency) to rasterize SVG to PNG.
 *  - icon-192.png, icon-512.png      the tile as is (rounded corners, transparent outside)
 *  - apple-touch-icon.png (180)      square, no transparency (iOS rounds the corners itself)
 *  - icon-maskable-512.png           full-bleed square; the mark inside the central 80 % safe zone
 *  - badge-96.png                    Android status-bar badge: white mark on transparent (Android uses alpha only)
 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ImageResponse } from "next/og.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "public", "icons");

const INK = "#17140f";
const PAPER = "#fbfaf7";
const VERMILION = "#f2542d";

/** The mark's two shapes in the 32×32 viewBox of LOGO_SVG. */
const dash = (fill) => `<rect x="6.5" y="14.25" width="8" height="3.5" rx="1.75" fill="${fill}"/>`;
const dot = (fill) => `<circle cx="21.25" cy="16" r="5.25" fill="${fill}"/>`;

const svgs = {
  /** LOGO_SVG itself. */
  tile: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="9" fill="${INK}"/>${dash(PAPER)}${dot(VERMILION)}</svg>`,
  /** Square tile (iOS applies its own mask; a transparent corner would show black). */
  square: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" fill="${INK}"/>${dash(PAPER)}${dot(VERMILION)}</svg>`,
  /** Maskable: full bleed, mark scaled to 80 % about the centre so a circular mask (radius 40 %) never clips it. */
  maskable: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" fill="${INK}"/><g transform="translate(16 16) scale(0.8) translate(-16 -16)">${dash(PAPER)}${dot(VERMILION)}</g></svg>`,
  /** Badge: the mark in white, nothing else (Android tints it; only alpha counts). Scaled up to fill the badge. */
  badge: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><g transform="translate(16 16) scale(1.45) translate(-16 -16)">${dash("#ffffff")}${dot("#ffffff")}</g></svg>`,
};

const jobs = [
  ["icon-192.png", svgs.tile, 192],
  ["icon-512.png", svgs.tile, 512],
  ["apple-touch-icon.png", svgs.square, 180],
  ["icon-maskable-512.png", svgs.maskable, 512],
  ["badge-96.png", svgs.badge, 96],
];

async function render(svg, size) {
  const src = `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
  const res = new ImageResponse(
    { type: "img", props: { src, width: size, height: size, style: { width: size, height: size } } },
    { width: size, height: size },
  );
  return Buffer.from(await res.arrayBuffer());
}

await mkdir(out, { recursive: true });
for (const [name, svg, size] of jobs) {
  const png = await render(svg, size);
  await writeFile(join(out, name), png);
  console.log(`public/icons/${name}  ${size}×${size}  ${png.length} bytes`);
}
