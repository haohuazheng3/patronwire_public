/** Line icons for the dashboard (24px grid, currentColor). Decorative: aria-hidden. */
import type { ReactNode } from "react";

function I({ children, className = "h-5 w-5" }: { children: ReactNode; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {children}
    </svg>
  );
}

export const BellIcon = (p: { className?: string }) => <I {...p}><path d="M6 17V11a6 6 0 1 1 12 0v6l1.5 2h-15z" /><path d="M10 21h4" /></I>;
export const MailIcon = (p: { className?: string }) => <I {...p}><rect x="3" y="5.5" width="18" height="13" rx="2.5" /><path d="m4 7.5 8 6 8-6" /></I>;
export const ClockIcon = (p: { className?: string }) => <I {...p}><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></I>;
export const MicIcon = (p: { className?: string }) => <I {...p}><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" /></I>;
export const LockIcon = (p: { className?: string }) => <I {...p}><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></I>;
export const StarIcon = (p: { className?: string; filled?: boolean }) => (
  <svg viewBox="0 0 24 24" className={p.className ?? "h-4 w-4"} fill={p.filled ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden>
    <path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8L3.5 9.7l5.9-.9z" />
  </svg>
);
export const XIcon = (p: { className?: string }) => <I {...p}><path d="M6 6l12 12M18 6L6 18" /></I>;
export const CheckIcon = (p: { className?: string }) => <I {...p}><path d="M5 12.5l4.5 4.5L19 7.5" /></I>;
export const ExternalIcon = (p: { className?: string }) => <I {...p}><path d="M14 4h6v6M20 4l-9 9M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4" /></I>;
export const PlusIcon = (p: { className?: string }) => <I {...p}><path d="M12 5v14M5 12h14" /></I>;
export const CardIcon = (p: { className?: string }) => <I {...p}><rect x="3" y="5.5" width="18" height="13" rx="2.5" /><path d="M3 10h18M7 15h3" /></I>;
export const UserIcon = (p: { className?: string }) => <I {...p}><circle cx="12" cy="8.5" r="3.5" /><path d="M5 20a7 7 0 0 1 14 0" /></I>;
export const UndoIcon = (p: { className?: string }) => <I {...p}><path d="M9 14L4 9l5-5" /><path d="M4 9h10a6 6 0 0 1 0 12h-3" /></I>;
