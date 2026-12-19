/**
 * Phone and browser illustrations for the install guide, drawn in HTML + inline SVG so they stay crisp, follow the
 * theme and weigh nothing. All aria-hidden: the step text carries the instruction. They show the steps as the
 * system's own screens look — simplified, never a screenshot, and the notification on the lock screen is labelled
 * as an example (no real brand or creator in it).
 */
import type { ReactNode } from "react";

export function Screen({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <div aria-hidden className={`mock ${className}`}>
      <div className="mock-screen">{children}</div>
    </div>
  );
}

/** Pulsing accent ring around the control the step is about. */
export function Hl({ children, label, below }: { children: ReactNode; label?: string; below?: boolean }) {
  return (
    <span className="mock-hl">
      {children}
      {label && <span className={below ? "mock-callout mock-callout-below" : "mock-callout"}>{label}</span>}
    </span>
  );
}

const Icon = ({ className = "", children }: { className?: string; children: ReactNode }) => (
  <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">{children}</svg>
);
const ShareIcon = ({ className = "" }) => <Icon className={className}><path d="M12 3v12" /><path d="M8 7l4-4 4 4" /><path d="M6 11v8a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2v-8" /></Icon>;
const PlusSquare = ({ className = "" }) => <Icon className={className}><rect x="3.5" y="3.5" width="17" height="17" rx="4" /><path d="M12 8v8M8 12h8" /></Icon>;
const Chevron = ({ dir, className = "" }: { dir: "l" | "r"; className?: string }) => <Icon className={className}>{dir === "l" ? <path d="M15 5l-7 7 7 7" /> : <path d="M9 5l7 7-7 7" />}</Icon>;
const Book = ({ className = "" }) => <Icon className={className}><path d="M4 5a2 2 0 0 1 2-2h5v18H6a2 2 0 0 1-2-2V5zM20 5a2 2 0 0 0-2-2h-5v18h5a2 2 0 0 0 2-2V5z" /></Icon>;
const Tabs = ({ className = "" }) => <Icon className={className}><rect x="4" y="7" width="13" height="13" rx="2" /><path d="M8 4h10a2 2 0 0 1 2 2v10" /></Icon>;
const Lock = ({ className = "" }) => <Icon className={className}><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></Icon>;
const Dots = ({ className = "" }) => <svg viewBox="0 0 24 24" className={className} fill="currentColor"><circle cx="12" cy="5" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="12" cy="19" r="2" /></svg>;
const Monitor = ({ className = "" }) => <Icon className={className}><rect x="3" y="4" width="18" height="12" rx="2" /><path d="M12 9v5M9.5 12.5L12 15l2.5-2.5M8 20h8" /></Icon>;
const Bell = ({ className = "" }) => <Icon className={className}><path d="M6 17V11a6 6 0 1 1 12 0v6l1 2H5zM10 21h4" /></Icon>;

/** The PatronWire mark (components/brand/Logo.tsx) as a Home Screen icon. */
export function AppIcon({ size = 44 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" className="shrink-0 rounded-[22%] shadow-[0_6px_18px_-6px_rgba(23,20,15,.35)]">
      <rect width="32" height="32" fill="#17140f" />
      <rect x="6.5" y="14.25" width="8" height="3.5" rx="1.75" fill="#fbfaf7" />
      <circle cx="21.25" cy="16" r="5.25" fill="#f2542d" />
    </svg>
  );
}

const Skels = () => (
  <div className="mock-fill">
    <div className="mock-skel w-3/4" />
    <div className="mock-skel w-1/2" />
    <div className="mock-skel w-2/3" />
  </div>
);

/* ---------------------------------------------------------------- iPhone */

export function SafariUrlMock() {
  return (
    <Screen>
      <Skels />
      <div className="mock-bar">
        <div className="mock-url"><Lock className="h-3.5 w-3.5 text-ink-3" /><span>patronwire.com</span></div>
        <div className="mock-toolbar"><Chevron dir="l" className="h-5 w-5" /><Chevron dir="r" className="h-5 w-5 opacity-40" /><ShareIcon className="h-5 w-5" /><Book className="h-5 w-5" /><Tabs className="h-5 w-5" /></div>
      </div>
    </Screen>
  );
}

export function SafariShareMock() {
  return (
    <Screen>
      <Skels />
      <div className="mock-bar">
        <div className="mock-url"><Lock className="h-3.5 w-3.5 text-ink-3" /><span>patronwire.com</span></div>
        <div className="mock-toolbar"><Chevron dir="l" className="h-5 w-5" /><Chevron dir="r" className="h-5 w-5 opacity-40" /><Hl label="Share"><ShareIcon className="h-5 w-5 text-accent" /></Hl><Book className="h-5 w-5" /><Tabs className="h-5 w-5" /></div>
      </div>
    </Screen>
  );
}

export function ShareSheetMock() {
  const rows: [ReactNode, string, boolean?][] = [
    [<Icon key="c" className="h-4 w-4"><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" /></Icon>, "Copy"],
    [<Book key="b" className="h-4 w-4" />, "Add Bookmark"],
    [<Icon key="f" className="h-4 w-4"><path d="M12 3l2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.6l6.2-.9z" /></Icon>, "Add to Favorites"],
    [<PlusSquare key="h" className="h-4 w-4" />, "Add to Home Screen", true],
    [<Icon key="m" className="h-4 w-4"><path d="M4 20l4-1 10-10-3-3L5 16z" /></Icon>, "Markup"],
  ];
  return (
    <Screen>
      <div className="mock-sheet">
        <div className="mock-sheet-head"><AppIcon size={28} /><div><div className="text-[11px] font-semibold leading-tight">PatronWire</div><div className="text-[10px] text-ink-3">patronwire.com</div></div></div>
        <ul className="mock-list">
          {rows.map(([icon, label, hl]) => (
            <li key={label} className={hl ? "mock-row mock-row-hl" : "mock-row"}>
              <span>{label}</span>
              {hl ? <Hl><span className="text-accent">{icon}</span></Hl> : <span className="text-ink-2">{icon}</span>}
            </li>
          ))}
        </ul>
      </div>
    </Screen>
  );
}

export function AddDialogMock() {
  return (
    <Screen>
      <div className="mock-sheet mock-sheet-tall">
        <div className="mock-dialog-bar"><span className="text-info">Cancel</span><span className="font-semibold">Add to Home Screen</span><Hl label="Add" below><span className="font-semibold text-accent">Add</span></Hl></div>
        <div className="mock-add-row"><AppIcon size={40} /><div className="min-w-0 flex-1"><div className="mock-field">PatronWire</div><div className="truncate text-[10px] text-ink-3">https://patronwire.com/dashboard</div></div></div>
        <p className="px-3 pt-2 text-[10px] leading-snug text-ink-3">An icon will be added to your Home Screen so you can quickly access this website.</p>
      </div>
    </Screen>
  );
}

export function HomeScreenMock() {
  return (
    <Screen>
      <div className="mock-home">
        {Array.from({ length: 7 }, (_, i) => <div key={i} className="mock-app"><span className="mock-app-icon" /><span className="mock-app-label" /></div>)}
        <div className="mock-app"><Hl><AppIcon size={38} /></Hl><span className="mock-app-name">PatronWire</span></div>
      </div>
      <div className="mock-dock"><span /><span /><span /><span /></div>
    </Screen>
  );
}

export function IosPermissionMock() {
  return (
    <Screen>
      <div className="mock-fill mock-dim"><div className="mock-skel w-3/4" /><div className="mock-skel w-1/2" /><div className="mock-skel w-2/3" /></div>
      <div className="mock-alert">
        <div className="mock-alert-title">“PatronWire” Would Like to Send You Notifications</div>
        <div className="mock-alert-text">Notifications may include alerts, sounds and icon badges.</div>
        <div className="mock-alert-buttons"><span>Don&apos;t Allow</span><Hl label="Allow" below><span className="font-semibold text-accent">Allow</span></Hl></div>
      </div>
    </Screen>
  );
}

/* ---------------------------------------------------------------- Android */

export function ChromeMenuMock() {
  return (
    <Screen>
      <div className="mock-chrome-bar"><div className="mock-url mock-url-top"><Lock className="h-3.5 w-3.5 text-ink-3" /><span>patronwire.com</span></div><Hl label="Menu" below><Dots className="h-5 w-5 text-accent" /></Hl></div>
      <Skels />
    </Screen>
  );
}

export function ChromeInstallMock() {
  const rows = ["New tab", "History", "Downloads", "Add to Home screen", "Settings"];
  const add = "Add to Home screen";
  return (
    <Screen>
      <div className="mock-menu">
        {rows.map((r) => (
          <div key={r} className={r === add ? "mock-row mock-row-hl" : "mock-row"}>
            <span>{r}</span>
            {r === add && <Hl><PlusSquare className="h-4 w-4 text-accent" /></Hl>}
          </div>
        ))}
      </div>
    </Screen>
  );
}

export function AndroidPermissionMock() {
  return (
    <Screen>
      <div className="mock-fill mock-dim"><div className="mock-skel w-3/4" /><div className="mock-skel w-1/2" /><div className="mock-skel w-2/3" /></div>
      <div className="mock-alert mock-alert-android">
        <div className="mock-alert-title text-start">Allow PatronWire to send you notifications?</div>
        <div className="mock-alert-buttons mock-alert-buttons-android"><span>Don&apos;t allow</span><Hl label="Allow" below><span className="font-semibold text-accent">Allow</span></Hl></div>
      </div>
    </Screen>
  );
}

/* ---------------------------------------------------------------- Desktop */

export function DesktopPermissionMock() {
  return (
    <Screen className="mock-wide">
      <div className="mock-chrome-bar"><div className="mock-url mock-url-top"><Lock className="h-3.5 w-3.5 text-ink-3" /><span>patronwire.com/dashboard</span></div><Monitor className="h-4 w-4 text-ink-3" /></div>
      <div className="mock-popover">
        <div className="text-[11px] font-semibold">patronwire.com wants to</div>
        <div className="mt-1 flex items-center gap-1.5 text-[11px] text-ink-2"><Bell className="h-3.5 w-3.5" /> Show notifications</div>
        <div className="mt-2 flex justify-end gap-2 text-[11px]"><span className="mock-btn">Block</span><Hl label="Allow" below><span className="mock-btn mock-btn-primary">Allow</span></Hl></div>
      </div>
      <div className="mock-fill"><div className="mock-skel w-3/4" /><div className="mock-skel w-1/2" /></div>
    </Screen>
  );
}

export function DesktopInstallMock() {
  return (
    <Screen className="mock-wide">
      <div className="mock-chrome-bar"><div className="mock-url mock-url-top"><Lock className="h-3.5 w-3.5 text-ink-3" /><span>patronwire.com</span></div><Hl label="Install" below><Monitor className="h-4 w-4 text-accent" /></Hl></div>
      <div className="mock-popover mock-popover-right">
        <div className="flex items-center gap-2"><AppIcon size={26} /><div><div className="text-[11px] font-semibold">Install app?</div><div className="text-[10px] text-ink-3">patronwire.com</div></div></div>
        <div className="mt-2 flex justify-end gap-2 text-[11px]"><span className="mock-btn">Cancel</span><span className="mock-btn mock-btn-primary">Install</span></div>
      </div>
      <div className="mock-fill"><div className="mock-skel w-3/4" /><div className="mock-skel w-1/2" /></div>
    </Screen>
  );
}

/* ---------------------------------------------------------------- hero */

/** How an alert looks on a lock screen. The wording is an example of the format, not a real alert. */
export function LockScreenMock() {
  return (
    <figure className="m-0">
      <div aria-hidden className="mock-phone">
        <div className="mock-phone-screen">
          <div className="mock-notch" />
          <div className="mock-clock"><div className="text-[13px] font-medium text-ink-2">Tuesday</div><div className="display mt-1 text-[64px] leading-none">9:41</div></div>
          <div className="mock-notif">
            <AppIcon size={36} />
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline justify-between gap-2"><span className="text-[12px] font-semibold uppercase tracking-wide text-ink-2">PatronWire</span><span className="text-[11px] text-ink-3">now</span></div>
              <div className="mt-0.5 text-[14px] font-semibold leading-snug">New sponsorship in your niche</div>
              <div className="text-[13px] leading-snug text-ink-2">A brand just sponsored a podcast in your niche · Matches your rule</div>
            </div>
          </div>
          <div className="mock-notif mock-notif-faded">
            <span className="h-9 w-9 shrink-0 rounded-[22%] bg-fill-3" />
            <div className="min-w-0 flex-1"><div className="mock-skel w-1/3" /><div className="mock-skel w-3/4" /></div>
          </div>
          <div className="mock-notif mock-notif-faded mock-notif-fainter">
            <span className="h-9 w-9 shrink-0 rounded-[22%] bg-fill-3" />
            <div className="min-w-0 flex-1"><div className="mock-skel w-1/4" /><div className="mock-skel w-2/3" /></div>
          </div>
          <div className="mock-home-bar" />
        </div>
        <div className="mock-phone-glow" />
      </div>
      <figcaption className="mt-3 text-center text-xs text-ink-3">Illustration of the notification format</figcaption>
    </figure>
  );
}
