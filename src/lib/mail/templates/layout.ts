/**
 * The shared frame of every PatronWire email: warm off-white field, one white card, serif headline, one vermilion
 * button, and a footer with "Manage alerts" and one-click unsubscribe. Inline styles only (Gmail strips <style>);
 * web fonts are not loaded by most clients, so the serif falls back to Georgia. Pure string building.
 */

export const BRAND = {
  field: "#f5f3ee",
  card: "#ffffff",
  ink: "#17140f",
  ink2: "#4a453d",
  ink3: "#7b756b",
  line: "#e7e3da",
  accent: "#f2542d",
  accentText: "#c63a15",
  serif: "'Instrument Serif', Georgia, 'Times New Roman', serif",
  sans: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif",
  mono: "ui-monospace, SFMono-Regular, Menlo, monospace",
} as const;

export function esc(s: string | null | undefined): string {
  return String(s ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);
}

/** Attribute-safe URL: only http(s) and mailto; anything else becomes "#". */
export function href(u: string | null | undefined): string {
  const s = String(u ?? "");
  return /^(https?:|mailto:)/i.test(s) ? esc(s) : "#";
}

export interface FooterLinks {
  /** Why they get this email, one sentence. */
  why: string;
  manageUrl: string;
  /** One-click unsubscribe page; null → the manage link carries the opt-out switch. */
  unsubscribeUrl: string | null;
}

export function button(label: string, url: string): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:24px 0 4px"><tr><td style="border-radius:999px;background:${BRAND.accent}"><a href="${href(url)}" style="display:inline-block;padding:13px 22px;border-radius:999px;font-family:${BRAND.sans};font-size:15px;font-weight:600;color:#ffffff;text-decoration:none">${esc(label)}</a></td></tr></table>`;
}

export function link(label: string, url: string, color: string = BRAND.accentText): string {
  return `<a href="${href(url)}" style="color:${color};text-decoration:underline;text-underline-offset:3px">${esc(label)}</a>`;
}

/** The whole document. `preheader` is the grey preview line in inbox lists. */
export function emailHtml(opts: { preheader: string; eyebrow?: string; heading: string; body: string; footer: FooterLinks; site: string }): string {
  const { footer: f } = opts;
  const unsub = f.unsubscribeUrl ? ` · ${link("Unsubscribe from alert emails", f.unsubscribeUrl, BRAND.ink3)}` : "";
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light only"><title>${esc(opts.heading)}</title></head>
<body style="margin:0;padding:0;background:${BRAND.field}">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(opts.preheader)}&#8199;&#65279;&#847;</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${BRAND.field}"><tr><td align="center" style="padding:28px 14px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px">
<tr><td style="padding:0 6px 16px;font-family:${BRAND.sans};font-size:17px;color:${BRAND.ink}">
<a href="${href(opts.site)}" style="color:${BRAND.ink};text-decoration:none"><span style="display:inline-block;width:9px;height:9px;border-radius:9px;background:${BRAND.accent};margin-right:8px;vertical-align:middle"></span><span style="font-weight:700;vertical-align:middle">Patron</span><span style="font-family:${BRAND.serif};font-style:italic;font-size:19px;vertical-align:middle">Wire</span></a>
</td></tr>
<tr><td style="background:${BRAND.card};border:1px solid ${BRAND.line};border-radius:24px;padding:28px 26px">
${opts.eyebrow ? `<div style="font-family:${BRAND.sans};font-size:11px;letter-spacing:.16em;text-transform:uppercase;font-weight:700;color:${BRAND.ink3};margin:0 0 10px">${esc(opts.eyebrow)}</div>` : ""}
<h1 style="margin:0 0 14px;font-family:${BRAND.serif};font-weight:400;font-size:30px;line-height:1.08;letter-spacing:-.01em;color:${BRAND.ink}">${esc(opts.heading)}</h1>
<div style="font-family:${BRAND.sans};font-size:15px;line-height:1.6;color:${BRAND.ink2}">${opts.body}</div>
</td></tr>
<tr><td style="padding:18px 8px 0;font-family:${BRAND.sans};font-size:12px;line-height:1.6;color:${BRAND.ink3}">
${esc(f.why)}<br>${link("Manage alerts", f.manageUrl, BRAND.ink3)}${unsub}<br>PatronWire · patronwire.com
</td></tr>
</table></td></tr></table></body></html>`;
}

/** The plain-text footer that matches emailHtml's. */
export function textFooter(f: FooterLinks): string {
  return ["—", f.why, `Manage alerts: ${f.manageUrl}`, f.unsubscribeUrl ? `Unsubscribe from alert emails: ${f.unsubscribeUrl}` : "", "PatronWire · patronwire.com"].filter(Boolean).join("\n");
}
