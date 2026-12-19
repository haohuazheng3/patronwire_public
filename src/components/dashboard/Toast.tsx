"use client";
/**
 * One toast at a time at the bottom of the screen: confirmations and rollbacks ("Couldn't save — undone").
 * Announced to screen readers; disappears after a few seconds; an optional action button (Undo, Upgrade).
 */
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";

export type ToastKind = "ok" | "error" | "info";
interface ToastItem { id: number; text: string; kind: ToastKind; action?: { label: string; run: () => void } }
type Show = (text: string, kind?: ToastKind, action?: ToastItem["action"]) => void;

const Ctx = createContext<Show>(() => undefined);

export function useToast(): Show {
  return useContext(Ctx);
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [item, setItem] = useState<ToastItem | null>(null);
  const seq = useRef(0);
  const show = useCallback<Show>((text, kind = "ok", action) => {
    seq.current += 1;
    setItem({ id: seq.current, text, kind, action });
  }, []);
  useEffect(() => {
    if (!item) return;
    const t = window.setTimeout(() => setItem((cur) => (cur?.id === item.id ? null : cur)), item.kind === "error" ? 6000 : 3500);
    return () => window.clearTimeout(t);
  }, [item]);
  return (
    <Ctx.Provider value={show}>
      {children}
      <div className="toast w-[min(92vw,440px)]" aria-live="polite" role="status">
        {item && (
          <div key={item.id} className="fade-in flex items-center gap-3 rounded-full border border-line-2 bg-[var(--pane-solid)] py-2.5 pe-2.5 ps-4 text-sm shadow-[var(--shadow-lift)]">
            <span className={`dot ${item.kind === "error" ? "dot-bad" : item.kind === "ok" ? "dot-ok" : ""}`} aria-hidden />
            <span className="min-w-0 flex-1">{item.text}</span>
            {item.action && (
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => { item.action!.run(); setItem(null); }}>
                {item.action.label}
              </button>
            )}
            <button type="button" className="btn btn-quiet btn-sm px-2" aria-label="Dismiss" onClick={() => setItem(null)}>
              <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden><path d="M5 5l10 10M15 5L5 15" /></svg>
            </button>
          </div>
        )}
      </div>
    </Ctx.Provider>
  );
}
