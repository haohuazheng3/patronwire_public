"use client";
/**
 * "Notifications on this device": says exactly where the member is (installed? signed in? allowed?) and offers the
 * one action that moves them forward. `elsewhere` names another device of the account that already gets alerts, so
 * a browser that cannot (Safari on iPhone before Add to Home Screen) says so instead of walking through a setup the
 * member already did. Ported from a sibling product.
 */
import "./install.css";
import type { ReactNode } from "react";
import { PendingLink } from "@/components/ui/PendingLink";
import { usePush, type PushState, type PushStatus } from "./usePush";

const PILL: Record<PushStatus, [string, string]> = {
  checking: ["Checking", "bg-fill-2 text-ink-3"],
  "in-app-browser": ["Open in browser", "bg-warn/15 text-warn"],
  "needs-install": ["Add to Home Screen", "bg-warn/15 text-warn"],
  unsupported: ["Not supported", "bg-fill-2 text-ink-3"],
  "needs-signin": ["Sign in", "bg-warn/15 text-warn"],
  denied: ["Blocked", "bg-bad/15 text-bad"],
  ready: ["Off", "bg-fill-2 text-ink-2"],
  on: ["On", "bg-ok/15 text-ok"],
};

export function StatusPill({ status }: { status: PushStatus }) {
  const [word, cls] = PILL[status];
  return <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ${cls}`}>{word}</span>;
}

function explain(p: PushState): ReactNode {
  switch (p.status) {
    case "checking":
      return "Checking this device…";
    case "in-app-browser":
      return <>This is an in-app browser, which cannot show notifications. Open patronwire.com in <b>Safari</b> or <b>Chrome</b>.</>;
    case "needs-install":
      return "On iPhone and iPad, notifications work once PatronWire is on your Home Screen. It takes three taps.";
    case "unsupported":
      return "This browser cannot show web notifications. Alerts come by email instead.";
    case "needs-signin":
      return "Sign in to link this device to your account.";
    case "denied":
      return p.platform === "ios"
        ? <>Notifications are blocked. Open <b>Settings → Notifications → PatronWire</b> and allow them, then come back.</>
        : <>Notifications are blocked for this site. Allow them in the browser&apos;s site settings (the icon left of the address), then reload.</>;
    case "ready":
      return p.standalone || p.platform !== "ios"
        ? "Get a banner the moment a brand starts paying creators like you — usually minutes after we find it, not days."
        : "Turn on notifications to get alerts on this device.";
    case "on":
      return p.platform === "desktop"
        ? "Alerts appear on this computer while it is awake. Turn them on on your phone too so nothing waits until morning."
        : "Alerts land on this device the moment they match.";
  }
}

export function PushSetup({ elsewhere = null, compact = false }: { elsewhere?: string | null; compact?: boolean }) {
  const p = usePush();
  const onElsewhere = Boolean(elsewhere) && p.status !== "on" && p.status !== "checking" && p.status !== "needs-signin";
  const pill: PushStatus = onElsewhere && !p.offHere ? "on" : p.status;
  return (
    <div aria-live="polite" className={compact ? "" : "pane-2 p-4 sm:p-5"}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h3 className="h3">This device</h3>
            <StatusPill status={pill} />
          </div>
          <p className="mt-1 max-w-xl text-sm text-ink-2">
            {onElsewhere ? (
              p.status === "needs-install"
                ? <>Alerts already reach <b>{elsewhere}</b>. To get them here too, add PatronWire to this Home Screen.</>
                : <>Alerts already reach <b>{elsewhere}</b>. {p.status === "ready" ? "You can turn them on here too." : ""}</>
            ) : explain(p)}
          </p>
        </div>
        <Actions p={p} elsewhere={onElsewhere} />
      </div>
      {p.status === "needs-install" && <IosMiniSteps />}
      {p.notice && <p className="mt-3 text-sm text-ok">{p.notice}</p>}
      {p.error && <p role="alert" className="mt-3 text-sm text-bad">{p.error}</p>}
    </div>
  );
}

function Actions({ p, elsewhere }: { p: PushState; elsewhere: boolean }) {
  const spin = p.busy ? <span className="spinner" aria-hidden /> : null;
  switch (p.status) {
    case "needs-install":
      return <PendingLink href="/install" className="btn btn-primary btn-sm">Show me how</PendingLink>;
    case "needs-signin":
      return <a href={`/?signin=1&next=${encodeURIComponent(typeof window === "undefined" ? "/dashboard" : window.location.pathname)}`} className="btn btn-primary btn-sm">Sign in</a>;
    case "ready":
      return (
        <div className="flex flex-wrap gap-2">
          {p.canInstall && <button type="button" className="btn btn-ghost btn-sm" disabled={p.busy} onClick={() => void p.install()}>Install app</button>}
          <button type="button" className="btn btn-primary btn-sm" disabled={p.busy || !p.signedIn} onClick={() => void p.turnOn()}>{spin}{elsewhere ? "Turn on here too" : "Turn on notifications"}</button>
        </div>
      );
    case "on":
      return (
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn btn-ghost btn-sm" disabled={p.busy} onClick={() => void p.sendTest()}>{spin}Send a test</button>
          <button type="button" className="btn btn-quiet btn-sm" disabled={p.busy} onClick={() => void p.turnOff()}>Turn off</button>
        </div>
      );
    case "denied":
    case "in-app-browser":
    case "unsupported":
      return <PendingLink href="/install" className="btn btn-ghost btn-sm">Setup guide</PendingLink>;
    default:
      return null;
  }
}

function IosMiniSteps() {
  const steps: [string, ReactNode][] = [
    ["Tap Share in Safari", <path key="s" d="M12 3v12M8 7l4-4 4 4M6 11v8a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2v-8" />],
    ["Add to Home Screen", <g key="a"><rect x="3.5" y="3.5" width="17" height="17" rx="4" /><path d="M12 8v8M8 12h8" /></g>],
    ["Open it, tap Turn on", <path key="o" d="M6 17V11a6 6 0 1 1 12 0v6l1 2H5zM10 21h4" />],
  ];
  return (
    <ol className="mt-4 grid gap-2 sm:grid-cols-3">
      {steps.map(([t, icon], i) => (
        <li key={t} className="flex items-center gap-3 rounded-md border border-line bg-fill-1 px-3 py-2.5 text-sm">
          <span className="step-num shrink-0">{i + 1}</span>
          <svg viewBox="0 0 24 24" className="h-5 w-5 shrink-0 text-ink-2" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>{icon}</svg>
          <span>{t}</span>
        </li>
      ))}
    </ol>
  );
}
