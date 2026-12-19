"use client";
/**
 * Settings, as an accordion: notifications (this device + all devices), email, digest time & quiet hours (time zone
 * detected from the browser), and the member's outlets. Every switch saves at once, optimistically.
 */
import { useEffect, useMemo, useState } from "react";
import { AUDIENCE_BANDS, CATEGORIES, PLATFORMS, audienceBand } from "@/lib/intel/taxonomy";
import { PLANS } from "@/lib/plans";
import type { ProfileView, SettingsView } from "@/lib/alerts/types";
import { PushSetup } from "@/components/push/PushSetup";
import { DeviceList } from "@/components/push/DeviceList";
import { PendingLink } from "@/components/ui/PendingLink";
import { api } from "./api";
import { bandName, hourLabel, limitText, platformName } from "./format";
import { BellIcon, ClockIcon, MailIcon, MicIcon, PlusIcon } from "./icons";
import { Section } from "./Section";
import { useDash } from "./state";
import { useToast } from "./Toast";

const GROUP = "settings";
const HOURS = Array.from({ length: 24 }, (_, h) => h);

function useSaveSettings() {
  const { data, setData } = useDash();
  const toast = useToast();
  return async (patch: Partial<SettingsView>, okText?: string) => {
    const before = data.settings;
    setData((d) => ({ ...d, settings: { ...d.settings, ...patch } }));
    const r = await api<{ settings: SettingsView }>("/api/me", "PATCH", patch);
    if (!r.ok) {
      setData((d) => ({ ...d, settings: before }));
      toast(`${r.message} Your change was undone.`, "error");
      return false;
    }
    setData((d) => ({ ...d, settings: r.data.settings }));
    if (okText) toast(okText);
    return true;
  };
}

function Toggle({ on, label, onChange, disabled }: { on: boolean; label: string; onChange: (v: boolean) => void; disabled?: boolean }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} className="toggle" disabled={disabled} onClick={() => onChange(!on)} />;
}

export function Settings({ unsubscribed }: { unsubscribed: boolean }) {
  const { data } = useDash();
  const s = data.settings;
  const activeDevices = data.devices.filter((d) => !d.disabledAt);
  const phone = activeDevices.find((d) => d.platform === "ios" || d.platform === "android");
  return (
    <div className="grid gap-3">
      <Section
        id="notifications"
        group={GROUP}
        icon={<BellIcon />}
        title="Notifications"
        summary={activeDevices.length ? `On for ${activeDevices.length} device${activeDevices.length === 1 ? "" : "s"}` : "No device yet — alerts go by email"}
        defaultOpen={!unsubscribed}
      >
        <PushSetup elsewhere={(phone ?? activeDevices[0])?.label ?? null} />
        <h3 className="mb-1 mt-5 text-sm font-semibold">Your devices</h3>
        <DeviceListWithToast />
      </Section>
      <Section id="email" group={GROUP} icon={<MailIcon />} title="Email" summary={s.emailOptOut ? "Alert emails are off" : s.emailWithPush ? "Email with every alert" : "Email when a push can't reach you"} defaultOpen={unsubscribed}>
        <EmailSettings unsubscribed={unsubscribed} />
      </Section>
      <Section id="timing" group={GROUP} icon={<ClockIcon />} title="Digest & quiet hours" summary={`Digest at ${hourLabel(s.digestHour)} · quiet ${hourLabel(s.quietStart)}–${hourLabel(s.quietEnd)} · ${s.timezone.replace(/_/g, " ")}`}>
        <TimingSettings />
      </Section>
      <Section id="outlets" group={GROUP} icon={<MicIcon />} title="Your outlets" summary={data.profiles.length ? data.profiles.map((p) => p.name || platformName(p.platform)).join(", ") : "Add your show, channel or newsletter"}>
        <Outlets />
      </Section>
    </div>
  );
}

function DeviceListWithToast() {
  const { data } = useDash();
  const toast = useToast();
  return <DeviceList initial={data.devices} onError={(m) => toast(m, "error")} />;
}

function EmailSettings({ unsubscribed }: { unsubscribed: boolean }) {
  const { data } = useDash();
  const save = useSaveSettings();
  const s = data.settings;
  return (
    <div className="grid gap-4">
      {unsubscribed && s.emailOptOut && (
        <p className="rounded-md bg-fill-1 px-4 py-3 text-sm text-ink-2">You unsubscribed from alert emails. Your inbox and push notifications keep working; switch emails back on below any time.</p>
      )}
      <div className="flex items-start justify-between gap-4">
        <div>
          <div className="font-medium">Alert emails</div>
          <p className="mt-0.5 text-sm text-ink-3">Instant alerts by email when a push can&apos;t reach you, and your daily or weekly digest. Sent to {s.email || "your account email"}.</p>
        </div>
        <Toggle on={!s.emailOptOut} label="Alert emails" onChange={(v) => void save({ emailOptOut: !v }, v ? "Alert emails are on." : "Alert emails are off.")} />
      </div>
      <div className="flex items-start justify-between gap-4">
        <div>
          <div className={`font-medium ${s.emailOptOut ? "text-ink-3" : ""}`}>Email me even when the push arrives</div>
          <p className="mt-0.5 text-sm text-ink-3">Off: phones that confirm delivery get the push only. Computers always get both, since they only show pushes while awake.</p>
        </div>
        <Toggle on={s.emailWithPush} disabled={s.emailOptOut} label="Email with every push" onChange={(v) => void save({ emailWithPush: v })} />
      </div>
      <p className="text-xs text-ink-3">Receipts and account notices are always sent. Every alert email has a one-click unsubscribe link.</p>
    </div>
  );
}

function zones(): string[] {
  try {
    const fn = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf;
    if (fn) return fn("timeZone");
  } catch {
    /* older browser */
  }
  return ["America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles", "Europe/London", "Europe/Berlin", "Asia/Tokyo", "Australia/Sydney", "UTC"];
}

function TimingSettings() {
  const { data } = useDash();
  const save = useSaveSettings();
  const s = data.settings;
  const all = useMemo(() => {
    const z = zones();
    return z.includes(s.timezone) ? z : [s.timezone, ...z];
  }, [s.timezone]);
  const [detected, setDetected] = useState<string | null>(null);
  useEffect(() => {
    const t = window.setTimeout(() => {
      try {
        setDetected(Intl.DateTimeFormat().resolvedOptions().timeZone || null);
      } catch {
        setDetected(null);
      }
    }, 0);
    return () => window.clearTimeout(t);
  }, []);
  const plan = PLANS[data.plan.id];
  const hasDaily = plan.limits.ruleCadences.includes("daily") || plan.limits.followCadences.includes("daily");
  return (
    <div className="grid gap-5">
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor="digest-hour">Digest time</label>
          <select id="digest-hour" className="select" value={s.digestHour} onChange={(e) => void save({ digestHour: Number(e.target.value) }, "Digest time saved.")}>
            {HOURS.map((h) => <option key={h} value={h}>{hourLabel(h)}</option>)}
          </select>
          <p className="mt-1 text-xs text-ink-3">{hasDaily ? "Daily digests arrive at this hour; weekly ones on Monday at this hour." : "Your weekly digest arrives on Monday at this hour."}</p>
        </div>
        <div>
          <label className="label" htmlFor="tz">Time zone</label>
          <select id="tz" className="select" value={s.timezone} onChange={(e) => void save({ timezone: e.target.value }, "Time zone saved.")}>
            {all.map((z) => <option key={z} value={z}>{z.replace(/_/g, " ")}</option>)}
          </select>
          {detected && detected !== s.timezone && (
            <button type="button" className="mt-1 text-xs text-ink-2 underline underline-offset-4" onClick={() => void save({ timezone: detected }, "Time zone saved.")}>
              Use this device&apos;s time zone ({detected.replace(/_/g, " ")})
            </button>
          )}
        </div>
      </div>
      <div>
        <div className="label">Quiet hours</div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="sr-only" htmlFor="quiet-start">From</label>
          <select id="quiet-start" className="select w-auto" value={s.quietStart} onChange={(e) => void save({ quietStart: Number(e.target.value) }, "Quiet hours saved.")}>
            {HOURS.map((h) => <option key={h} value={h}>{hourLabel(h)}</option>)}
          </select>
          <span className="text-sm text-ink-3">to</span>
          <label className="sr-only" htmlFor="quiet-end">Until</label>
          <select id="quiet-end" className="select w-auto" value={s.quietEnd} onChange={(e) => void save({ quietEnd: Number(e.target.value) }, "Quiet hours saved.")}>
            {HOURS.map((h) => <option key={h} value={h}>{hourLabel(h)}</option>)}
          </select>
        </div>
        <p className="mt-1 text-xs text-ink-3">{s.quietStart === s.quietEnd ? "No quiet hours: instant alerts go out around the clock." : "Instant alerts found during quiet hours wait until they end."}</p>
      </div>
    </div>
  );
}

interface OutletDraft { platform: string; url: string; name: string; audience: string; categories: string[] }

function Outlets() {
  const { data, setData } = useDash();
  const toast = useToast();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const limit = data.plan.limits.outlets;
  const used = data.profiles.length;
  const full = limit != null && used >= limit;
  const setProfiles = (fn: (ps: ProfileView[]) => ProfileView[]) =>
    setData((d) => {
      const profiles = fn(d.profiles);
      return { ...d, profiles, plan: { ...d.plan, usage: { ...d.plan.usage, outlets: profiles.length } } };
    });

  async function remove(p: ProfileView) {
    const before = data.profiles;
    setProfiles((ps) => ps.filter((x) => x.id !== p.id));
    const r = await api(`/api/me/profiles/${encodeURIComponent(p.id)}`, "DELETE");
    if (!r.ok) {
      setProfiles(() => before);
      toast(r.message, "error");
    }
  }

  return (
    <div className="grid gap-4">
      <p className="text-sm text-ink-2">
        Your own show, channel or newsletter. We use its niche and size to find brands paying creators like you.{" "}
        <span className="text-ink-3"><span className="num">{limitText(used, limit)}</span> on {PLANS[data.plan.id].name}.</span>
      </p>
      {data.profiles.length > 0 && (
        <ul className="grid gap-2">
          {data.profiles.map((p) =>
            editing === p.id ? (
              <li key={p.id}>
                <OutletForm
                  initial={{ platform: p.platform, url: p.url ?? "", name: p.name ?? "", audience: p.audience != null ? String(p.audience) : "", categories: p.categories }}
                  onCancel={() => setEditing(null)}
                  onSubmit={async (d) => {
                    const r = await api<{ profile: ProfileView }>(`/api/me/profiles/${encodeURIComponent(p.id)}`, "PATCH", outletBody(d));
                    if (!r.ok) return r.message;
                    setProfiles((ps) => ps.map((x) => (x.id === p.id ? r.data.profile : x)));
                    setEditing(null);
                    toast("Outlet saved.");
                    return null;
                  }}
                />
              </li>
            ) : (
              <li key={p.id} className="pane-2 flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                <div className="min-w-0">
                  <div className="font-medium">{p.name || platformName(p.platform)}</div>
                  <div className="text-xs text-ink-3">
                    {[platformName(p.platform), p.audience != null ? `${p.audience.toLocaleString("en-US")} audience` : bandName(p.audienceBand), p.categories.map((c) => CATEGORIES.find((x) => x.slug === c)?.name ?? c).join(", ")].filter(Boolean).join(" · ")}
                  </div>
                </div>
                <div className="flex gap-1.5">
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing(p.id)}>Edit</button>
                  <button type="button" className="btn btn-quiet btn-sm text-bad" onClick={() => void remove(p)}>Remove</button>
                </div>
              </li>
            ),
          )}
        </ul>
      )}
      {adding ? (
        <OutletForm
          initial={{ platform: "podcast", url: "", name: "", audience: "", categories: [] }}
          onCancel={() => setAdding(false)}
          onSubmit={async (d) => {
            const r = await api<{ profile: ProfileView }>("/api/me/profiles", "POST", outletBody(d));
            if (!r.ok) return r.message;
            setProfiles((ps) => [...ps, r.data.profile]);
            setAdding(false);
            toast("Outlet added.");
            return null;
          }}
        />
      ) : (
        <div>
          <button type="button" className="btn btn-ghost btn-sm" disabled={full} onClick={() => setAdding(true)}><PlusIcon className="h-4 w-4" />Add outlet</button>
          {full && <span className="ms-2 text-xs text-ink-3">Limit reached. <PendingLink href="/pricing?from=outlets" className="underline underline-offset-4">Upgrade for more</PendingLink></span>}
        </div>
      )}
    </div>
  );
}

function outletBody(d: OutletDraft) {
  const n = Number(d.audience.replace(/[^0-9]/g, ""));
  return {
    platform: d.platform,
    url: d.url.trim() || null,
    name: d.name.trim() || null,
    audience: d.audience.trim() === "" || !Number.isFinite(n) ? null : n,
    categories: d.categories.slice(0, 5),
  };
}

function OutletForm({ initial, onCancel, onSubmit }: { initial: OutletDraft; onCancel: () => void; onSubmit: (d: OutletDraft) => Promise<string | null> }) {
  const [d, setD] = useState<OutletDraft>(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const n = Number(d.audience.replace(/[^0-9]/g, ""));
  const band = d.audience.trim() && Number.isFinite(n) && n > 0 ? AUDIENCE_BANDS.find((b) => b.id === audienceBand(n))?.name : null;
  return (
    <form
      className="card grid gap-4 p-4"
      onSubmit={async (e) => {
        e.preventDefault();
        if (d.url.trim() && !/^https?:\/\//i.test(d.url.trim())) return setError("The link must start with https://");
        setBusy(true);
        setError(await onSubmit(d));
        setBusy(false);
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor="o-platform">Platform</label>
          <select id="o-platform" className="select" value={d.platform} onChange={(e) => setD({ ...d, platform: e.target.value })}>
            {PLATFORMS.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </div>
        <div>
          <label className="label" htmlFor="o-name">Name</label>
          <input id="o-name" className="input" maxLength={120} placeholder="Your show or channel" value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} />
        </div>
        <div>
          <label className="label" htmlFor="o-url">Link</label>
          <input id="o-url" className="input" maxLength={500} inputMode="url" placeholder="https://" value={d.url} onChange={(e) => setD({ ...d, url: e.target.value })} />
        </div>
        <div>
          <label className="label" htmlFor="o-aud">Audience</label>
          <input id="o-aud" className="input num" inputMode="numeric" placeholder="Subscribers, listeners or followers" value={d.audience} onChange={(e) => setD({ ...d, audience: e.target.value })} />
          {band && <p className="mt-1 text-xs text-ink-3">Size group: {band}</p>}
        </div>
      </div>
      <fieldset>
        <legend className="label">Niches <span className="font-normal text-ink-3">(up to 5)</span></legend>
        <div className="flex flex-wrap gap-2">
          {CATEGORIES.map((c) => {
            const on = d.categories.includes(c.slug);
            return (
              <button key={c.slug} type="button" className="chip" aria-pressed={on} disabled={!on && d.categories.length >= 5} onClick={() => setD({ ...d, categories: on ? d.categories.filter((x) => x !== c.slug) : [...d.categories, c.slug] })}>
                {c.name}
              </button>
            );
          })}
        </div>
      </fieldset>
      {error && <p role="alert" className="text-sm text-bad">{error}</p>}
      <div className="flex gap-2">
        <button type="submit" className="btn btn-ink btn-sm" disabled={busy}>{busy && <span className="spinner" aria-hidden />}Save</button>
        <button type="button" className="btn btn-quiet btn-sm" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}
