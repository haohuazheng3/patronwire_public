"use client";
import { useSyncExternalStore } from "react";
import { applyTheme, currentTheme, type Theme } from "@/lib/theme";

function subscribe(cb: () => void) {
  window.addEventListener("pw:theme", cb);
  return () => window.removeEventListener("pw:theme", cb);
}

export function ThemeToggle() {
  // Server snapshot "light"; the real theme (set before paint by THEME_BOOT) is read on the client.
  const t = useSyncExternalStore<Theme>(subscribe, currentTheme, () => "light");
  const next: Theme = t === "dark" ? "light" : "dark";
  return (
    <button
      type="button"
      className="btn btn-quiet btn-sm !px-2.5"
      aria-label={`Switch to ${next} theme`}
      title={`Switch to ${next} theme`}
      onClick={() => applyTheme(next)}
      suppressHydrationWarning
    >
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
        {t === "dark" ? (
          <>
            <circle cx="12" cy="12" r="4.2" />
            <path d="M12 2.5v2M12 19.5v2M4.6 4.6l1.4 1.4M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4 6 18M18 6l1.4-1.4" />
          </>
        ) : (
          <path d="M20.5 14.2A8.5 8.5 0 0 1 9.8 3.5a8.5 8.5 0 1 0 10.7 10.7Z" />
        )}
      </svg>
    </button>
  );
}
