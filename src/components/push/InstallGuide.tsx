"use client";
/**
 * /install — the illustrated "put PatronWire on your Home Screen and turn on notifications" guide. Picks the platform
 * from the device, lets the reader switch, and keeps the live notification switch next to the steps. The page
 * around it is server-rendered (the steps are in the HTML for readers without JavaScript).
 */
import "./install.css";
import { useState, type ReactNode } from "react";
import { PendingLink } from "@/components/ui/PendingLink";
import { usePush, type PushState } from "./usePush";
import {
  AddDialogMock, AndroidPermissionMock, ChromeInstallMock, ChromeMenuMock, DesktopInstallMock, DesktopPermissionMock, HomeScreenMock,
  IosPermissionMock, LockScreenMock, SafariShareMock, SafariUrlMock, ShareSheetMock,
} from "./Mocks";

type Tab = "ios" | "android" | "desktop";
interface Step { title: string; text: ReactNode; art: ReactNode; action?: "notify" | "install" }

const TABS: Record<Tab, string> = { ios: "iPhone & iPad", android: "Android", desktop: "Computer" };
const INTRO: Record<Tab, string> = {
  ios: "Six steps, about a minute. Safari only allows notifications for sites on your Home Screen (iOS 16.4 or later).",
  android: "Chrome can send notifications straight away; installing the app keeps PatronWire one tap away.",
  desktop: "Chrome, Edge, Firefox and Safari on a Mac all show notifications while the computer is awake.",
};

const STEPS: Record<Tab, (p: PushState) => Step[]> = {
  ios: () => [
    { title: "Open patronwire.com in Safari", text: <>Notifications on iPhone only work from <b>Safari</b> (not an in-app browser).</>, art: <SafariUrlMock /> },
    { title: "Tap Share", text: <>The square with an arrow, at the bottom of the screen (at the top on iPad).</>, art: <SafariShareMock /> },
    { title: "Choose Add to Home Screen", text: <>Scroll the list if you don&apos;t see it at first.</>, art: <ShareSheetMock /> },
    { title: "Tap Add", text: <>Keep the name PatronWire, then tap <b>Add</b> in the corner.</>, art: <AddDialogMock /> },
    { title: "Open PatronWire from the Home Screen", text: <>Use the new icon — not Safari — from now on. Sign in there once.</>, art: <HomeScreenMock /> },
    { title: "Turn on notifications", text: <>Tap the button below, then <b>Allow</b>.</>, art: <IosPermissionMock />, action: "notify" },
  ],
  android: (p) => [
    { title: "Open patronwire.com in Chrome", text: <>Tap the menu <b>⋮</b> in the top corner.</>, art: <ChromeMenuMock /> },
    { title: p.canInstall ? "Install the app" : "Add to Home screen", text: p.canInstall ? <>Tap <b>Install</b> below — or <b>Add to Home screen</b> in the menu.</> : <>Choose <b>Add to Home screen</b> (or <b>Install app</b>) in the menu.</>, art: <ChromeInstallMock />, action: "install" },
    { title: "Open it from the Home screen", text: <>PatronWire opens full screen, like any app.</>, art: <HomeScreenMock /> },
    { title: "Turn on notifications", text: <>Tap the button below, then <b>Allow</b>.</>, art: <AndroidPermissionMock />, action: "notify" },
  ],
  desktop: () => [
    { title: "Turn on notifications", text: <>Tap the button below and choose <b>Allow</b> when the browser asks.</>, art: <DesktopPermissionMock />, action: "notify" },
    { title: "Install the app (optional)", text: <>Chrome and Edge show an install icon in the address bar: PatronWire then opens in its own window.</>, art: <DesktopInstallMock />, action: "install" },
    { title: "Add your phone too", text: <>A computer only shows notifications while it is awake. Open this page on your phone to get alerts anywhere.</>, art: <HomeScreenMock /> },
  ],
};

const NOTES: { q: string; a: string }[] = [
  { q: "What will I be notified about?", a: "Only what your alert rules and follows match: a brand opening a creator program, sponsoring creators in your niche, starting to sponsor for the first time, and the other alert types your plan includes. You choose them in your dashboard." },
  { q: "How many notifications will I get?", a: "At most six an hour; several at once arrive as one. Nothing during your quiet hours (10 pm to 8 am by default) — those wait until the morning." },
  { q: "What if notifications don't work on my device?", a: "Alerts then come by email. You can also get email alongside notifications, or switch email off, in Settings." },
  { q: "Can I turn them off later?", a: "Yes: in Settings, per device, or in your phone's notification settings. Removing the Home Screen icon also stops them." },
];

export function InstallGuide() {
  const p = usePush();
  const [picked, setTab] = useState<Tab | null>(null);
  const tab: Tab = picked ?? (p.platform === "unknown" ? "ios" : p.platform);
  const steps = STEPS[tab](p);
  const signedIn = p.signedIn === true;
  const on = p.status === "on";

  return (
    <div className="container-site pb-20 pt-8 sm:pt-12">
      <section className="grid items-center gap-10 lg:grid-cols-[1.1fr_0.9fr]">
        <div>
          <div className="eyebrow mb-4">Notifications</div>
          <h1 className="h1">Get sponsorship alerts on your lock screen</h1>
          <p className="lede mt-5 max-w-xl">Add PatronWire to your Home Screen and turn on notifications. When a brand starts paying creators like you, you hear about it in minutes — not in next week&apos;s newsletter.</p>
          <div className="mt-7 flex flex-wrap gap-3">
            <a href="#steps" className="btn btn-primary btn-lg">See the steps</a>
            {on ? (
              <button type="button" className="btn btn-ghost btn-lg" disabled={p.busy} onClick={() => void p.sendTest()}>Send a test</button>
            ) : p.status === "ready" && signedIn ? (
              <button type="button" className="btn btn-ghost btn-lg" disabled={p.busy} onClick={() => void p.turnOn()}>{p.busy && <span className="spinner" aria-hidden />}Turn on here</button>
            ) : null}
          </div>
          <Progress p={p} />
          {p.notice && <p className="mt-4 text-sm text-ok" aria-live="polite">{p.notice}</p>}
          {p.error && <p role="alert" className="mt-4 text-sm text-bad">{p.error}</p>}
        </div>
        <LockScreenMock />
      </section>

      <section id="steps" className="mt-20 scroll-mt-24">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h2 className="h2">How to set it up</h2>
            <p className="mt-2 text-ink-2">{INTRO[tab]}</p>
          </div>
          <div className="seg" role="tablist" aria-label="Your device">
            {(["ios", "android", "desktop"] as Tab[]).map((t) => (
              <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)}>{TABS[t]}</button>
            ))}
          </div>
        </div>
        <ol className="mt-8 grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {steps.map((s, i) => (
            <li key={s.title} className="pane flex flex-col p-5 sm:p-6">
              <div className="flex items-center gap-3"><span className="step-num">{i + 1}</span><h3 className="h3">{s.title}</h3></div>
              <p className="mt-2 text-sm leading-relaxed text-ink-2">{s.text}</p>
              <div className="mt-5 flex flex-1 items-end justify-center pt-6">{s.art}</div>
              {s.action && <StepAction kind={s.action} p={p} />}
            </li>
          ))}
        </ol>
      </section>

      <section className="mt-16 grid gap-3 md:grid-cols-2">
        {NOTES.map(({ q, a }) => (
          <div key={q} className="pane-2 p-5"><h3 className="font-semibold">{q}</h3><p className="mt-2 text-sm leading-relaxed text-ink-2">{a}</p></div>
        ))}
      </section>

      <section className="pane pane-xl mt-16 flex flex-wrap items-center justify-between gap-4 p-6 sm:p-8">
        <h2 className="h2">Notifications on? Set what they tell you.</h2>
        <PendingLink href="/dashboard?tab=rules" className="btn btn-ink btn-lg">Open alert rules</PendingLink>
      </section>
    </div>
  );
}

function Progress({ p }: { p: PushState }) {
  const items: [string, boolean, boolean][] = [
    ["On your Home Screen", p.standalone, p.platform === "ios"],
    ["Signed in", p.signedIn === true, true],
    ["Notifications on", p.status === "on", true],
  ];
  return (
    <div className="mt-8 flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
      {items.filter(([, , show]) => show).map(([label, done]) => (
        <span key={label} className="check-row"><span className="check-dot" data-on={done}>{done ? "✓" : ""}</span><span className={done ? "text-ink" : "text-ink-3"}>{label}</span></span>
      ))}
      {p.status === "denied" && <span className="text-bad">Notifications are blocked — allow them in your settings, then reload.</span>}
    </div>
  );
}

function StepAction({ kind, p }: { kind: "notify" | "install"; p: PushState }) {
  const signIn = `/?signin=1&next=${encodeURIComponent("/install")}`;
  if (kind === "install") {
    if (!p.canInstall) return null;
    return <button type="button" className="btn btn-ink mt-4 w-full" disabled={p.busy} onClick={() => void p.install()}>Install</button>;
  }
  if (p.status === "on") return <div className="mt-4 rounded-md bg-ok/10 px-4 py-3 text-sm text-ok">Notifications are on.{" "}<button type="button" className="underline" disabled={p.busy} onClick={() => void p.sendTest()}>Send a test</button></div>;
  if (p.status === "needs-install") return <div className="mt-4 rounded-md bg-fill-1 px-4 py-3 text-sm text-ink-3">Do this in the Home Screen app, after step 5.</div>;
  if (p.status === "needs-signin" || (p.status === "ready" && p.signedIn === false)) return <a href={signIn} className="btn btn-primary mt-4 w-full">Sign in, then turn on</a>;
  if (p.status === "ready") return <button type="button" className="btn btn-primary mt-4 w-full" disabled={p.busy} onClick={() => void p.turnOn()}>{p.busy && <span className="spinner" aria-hidden />}Turn on notifications</button>;
  if (p.status === "denied") return <div className="mt-4 rounded-md bg-bad/10 px-4 py-3 text-sm text-bad">Blocked. Allow notifications for PatronWire in your settings, then reload.</div>;
  if (p.status === "in-app-browser") return <div className="mt-4 rounded-md bg-warn/10 px-4 py-3 text-sm text-warn">Open this page in Safari or Chrome first.</div>;
  if (p.status === "unsupported") return <div className="mt-4 rounded-md bg-fill-1 px-4 py-3 text-sm text-ink-3">This browser cannot show notifications. Alerts come by email.</div>;
  return null;
}
