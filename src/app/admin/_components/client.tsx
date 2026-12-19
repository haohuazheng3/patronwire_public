"use client";
/**
 * Interactive bits of the ops console. Every button answers at once (optimistic state), posts JSON to /api/admin/*,
 * refreshes the server data on success, and on failure puts the old state back and says why in a toast.
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useRouter } from "next/navigation";

/* ------------------------------------------------------------------ toasts */

type Toast = { id: number; text: string; tone: "ok" | "bad" };
let toasts: Toast[] = [];
let nextId = 1;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function toast(text: string, tone: "ok" | "bad" = "ok") {
  const id = nextId++;
  toasts = [...toasts.slice(-3), { id, text, tone }];
  emit();
  window.setTimeout(() => {
    toasts = toasts.filter((t) => t.id !== id);
    emit();
  }, tone === "bad" ? 7000 : 3000);
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
const EMPTY: Toast[] = [];

export function Toaster() {
  const list = useSyncExternalStore(subscribe, () => toasts, () => EMPTY);
  if (!list.length) return null;
  return (
    <div className="toast flex w-[min(92vw,420px)] flex-col gap-2" role="status" aria-live="polite">
      {list.map((t) => (
        <div key={t.id} className="pane fade-in px-4 py-3 text-sm" style={t.tone === "bad" ? { borderColor: "var(--bad)" } : undefined}>
          <span className={t.tone === "bad" ? "text-bad" : "text-ink"}>{t.text}</span>
        </div>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ posting */

export async function adminPost(endpoint: string, body: Record<string, unknown>): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; error: string }> {
  try {
    const res = await fetch(endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), cache: "no-store" });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (res.ok) return { ok: true, data };
    if (res.status === 401) return { ok: false, error: "Signed out — reload the page and sign in again." };
    const detail = Array.isArray(data.detail) ? data.detail.join("; ") : typeof data.detail === "string" ? data.detail : "";
    return { ok: false, error: detail || String(data.error ?? `HTTP ${res.status}`) };
  } catch {
    return { ok: false, error: "Network error — nothing was changed." };
  }
}

/** POST + refresh, with a pending flag. */
export function useAdminPost(endpoint: string) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const run = useCallback(
    async (body: Record<string, unknown>, okText?: string) => {
      setPending(true);
      const r = await adminPost(endpoint, body);
      setPending(false);
      if (r.ok) {
        if (okText) toast(okText);
        router.refresh();
      } else toast(r.error, "bad");
      return r;
    },
    [endpoint, router],
  );
  return { run, pending };
}

/**
 * A button whose label flips to `doneLabel` the moment it is pressed. On failure it flips back and a toast explains.
 */
export function ActionButton({
  endpoint,
  body,
  label,
  doneLabel,
  variant = "ghost",
  confirm,
  okText,
  className = "",
}: {
  endpoint: string;
  body: Record<string, unknown>;
  label: string;
  doneLabel: string;
  variant?: "ghost" | "ink" | "primary" | "quiet";
  confirm?: string;
  okText?: string;
  className?: string;
}) {
  const { run } = useAdminPost(endpoint);
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className={`btn btn-sm btn-${variant} ${className}`}
      disabled={done}
      aria-live="polite"
      onClick={async () => {
        if (confirm && !window.confirm(confirm)) return;
        setDone(true);
        const r = await run(body, okText);
        if (!r.ok) setDone(false);
      }}
    >
      {done ? doneLabel : label}
    </button>
  );
}

/* ------------------------------------------------------------------ toolbar */

const AUTO_KEY = "pw:admin:auto";

/** Auto-refresh (router.refresh every 30 s while visible, remembered per browser), manual refresh, health, sign out. */
export function AdminTools({ via, email }: { via: "password" | "clerk"; email: string | null }) {
  const router = useRouter();
  const [auto, setAuto] = useState(false);
  const [tick, setTick] = useState(0);
  const [spinning, setSpinning] = useState(false);
  useEffect(() => {
    // Read the remembered choice after hydration (the server-rendered label must match the first client render).
    const t = window.setTimeout(() => {
      try {
        setAuto(localStorage.getItem(AUTO_KEY) === "1");
      } catch {
        /* storage blocked */
      }
    }, 0);
    return () => window.clearTimeout(t);
  }, []);
  useEffect(() => {
    if (!auto) return;
    const id = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        router.refresh();
        setTick((t) => t + 1);
      }
    }, 30_000);
    return () => window.clearInterval(id);
  }, [auto, router]);
  const toggle = () => {
    const v = !auto;
    setAuto(v);
    try {
      localStorage.setItem(AUTO_KEY, v ? "1" : "0");
    } catch {
      /* ignore */
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <button type="button" className="chip !px-3 !py-1.5 !text-xs" aria-pressed={auto} onClick={toggle} title="Reload the data every 30 seconds while this tab is visible">
        {auto ? `Auto · 30 s${tick ? ` · ${tick}` : ""}` : "Auto-refresh"}
      </button>
      <button
        type="button"
        className="chip !px-3 !py-1.5 !text-xs"
        onClick={() => {
          setSpinning(true);
          router.refresh();
          window.setTimeout(() => setSpinning(false), 600);
        }}
      >
        {spinning ? <span className="spinner" aria-hidden /> : null}
        Refresh
      </button>
      <a href="/api/health" className="chip !px-3 !py-1.5 !text-xs" target="_blank" rel="noreferrer">
        health
      </a>
      <a href="/api/health?deep=1" className="chip !px-3 !py-1.5 !text-xs" target="_blank" rel="noreferrer" title="Wakes the database">
        deep
      </a>
      {via === "password" ? (
        <form action="/api/admin/logout" method="post">
          <button className="chip !px-3 !py-1.5 !text-xs" type="submit">
            Sign out
          </button>
        </form>
      ) : (
        <span className="px-1 text-xs text-ink-3" title={email ?? undefined}>
          via Clerk
        </span>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ misc */

/** Copies text (an id, an email) with a one-word confirmation. */
export function CopyText({ text, children }: { text: string; children?: ReactNode }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | null>(null);
  useEffect(() => () => { if (timer.current) window.clearTimeout(timer.current); }, []);
  return (
    <button
      type="button"
      className="cursor-copy text-left hover:text-ink"
      title="Copy"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          timer.current = window.setTimeout(() => setCopied(false), 1200);
        } catch {
          /* clipboard blocked */
        }
      }}
    >
      {copied ? "copied" : (children ?? text)}
    </button>
  );
}
