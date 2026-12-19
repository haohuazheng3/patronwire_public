/** Light (default) / dark theme: one attribute on <html>, persisted, applied before paint. */
export type Theme = "light" | "dark";
export const THEME_KEY = "pw:theme";
export const THEME_COLORS: Record<Theme, string> = { light: "#f5f3ee", dark: "#0d0c0b" };

/** Inline in <head> so a dark reader never sees a light flash. Follows the OS until the person picks one. */
export const THEME_BOOT = `(function(){try{var t=localStorage.getItem('${THEME_KEY}');if(t!=='dark'&&t!=='light'){t=window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light';}var d=document.documentElement;d.setAttribute('data-theme',t);var m=document.querySelector('meta[name="theme-color"]');if(m)m.setAttribute('content',t==='dark'?'${THEME_COLORS.dark}':'${THEME_COLORS.light}');}catch(e){}})();`;

export function currentTheme(): Theme {
  if (typeof document === "undefined") return "light";
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

export function applyTheme(t: Theme): void {
  document.documentElement.dataset.theme = t;
  try { localStorage.setItem(THEME_KEY, t); } catch { /* private mode */ }
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", THEME_COLORS[t]);
  window.dispatchEvent(new CustomEvent<Theme>("pw:theme", { detail: t }));
}
