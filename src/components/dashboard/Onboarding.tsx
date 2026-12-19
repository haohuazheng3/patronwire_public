"use client";
/**
 * First run (or ?setup=1): three short steps.
 *  1. Niches.  2. Main platform + audience size → POST /api/me/onboard creates the outlet and the starter rule
 *  "Brands paying creators like you".  3. Turn on notifications on this device (or install the app first on iPhone).
 * "Skip for now" marks onboarding done without creating anything.
 */
import { useState } from "react";
import { AUDIENCE_BANDS, CATEGORIES, PLATFORMS } from "@/lib/intel/taxonomy";
import type { ProfileView, RuleView } from "@/lib/alerts/types";
import { PushSetup } from "@/components/push/PushSetup";
import { PendingLink } from "@/components/ui/PendingLink";
import { api } from "./api";
import { useDash } from "./state";
import { useToast } from "./Toast";

const MAIN_PLATFORMS = ["podcast", "youtube", "newsletter", "tiktok", "instagram", "twitch"];

function browserZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

export function Onboarding({ onDone }: { onDone: () => void }) {
  const { data, setData } = useDash();
  const toast = useToast();
  const first = data.profiles[0];
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [categories, setCategories] = useState<string[]>(first?.categories ?? []);
  const [platform, setPlatform] = useState<string>(first?.platform ?? "podcast");
  const [band, setBand] = useState<string>(first?.audienceBand ?? "");
  const [audience, setAudience] = useState<string>(first?.audience != null ? String(first.audience) : "");
  const [name, setName] = useState<string>(first?.name ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ruleName, setRuleName] = useState<string | null>(null);
  const platforms = PLATFORMS.filter((p) => MAIN_PLATFORMS.includes(p.id));
  const others = PLATFORMS.filter((p) => !MAIN_PLATFORMS.includes(p.id));

  const markDone = () => setData((d) => ({ ...d, settings: { ...d.settings, onboardedAt: d.settings.onboardedAt ?? new Date().toISOString() } }));

  async function skip() {
    setBusy(true);
    const r = await api("/api/me/onboard", "POST", { skip: true, timezone: browserZone() });
    setBusy(false);
    if (!r.ok) return toast(r.message, "error");
    markDone();
    onDone();
  }

  async function save() {
    setError(null);
    const n = Number(audience.replace(/[^0-9]/g, ""));
    const body = {
      platform,
      name: name.trim() || null,
      audience: audience.trim() && Number.isFinite(n) ? n : null,
      audienceBand: audience.trim() ? null : band || null,
      categories,
      timezone: browserZone(),
    };
    setBusy(true);
    const r = await api<{ profile: ProfileView | null; rule: RuleView | null }>("/api/me/onboard", "POST", body);
    setBusy(false);
    if (!r.ok) return setError(r.message);
    const { profile, rule } = r.data;
    setData((d) => {
      const profiles = profile ? (d.profiles.some((p) => p.id === profile.id) ? d.profiles.map((p) => (p.id === profile.id ? profile : p)) : [...d.profiles, profile]) : d.profiles;
      const rules = rule ? (d.rules.some((x) => x.id === rule.id) ? d.rules.map((x) => (x.id === rule.id ? rule : x)) : [...d.rules, rule]) : d.rules;
      return {
        ...d,
        profiles,
        rules,
        settings: { ...d.settings, onboardedAt: d.settings.onboardedAt ?? new Date().toISOString(), timezone: body.timezone ?? d.settings.timezone },
        plan: { ...d.plan, usage: { ...d.plan.usage, rules: rules.length, outlets: profiles.length } },
      };
    });
    setRuleName(rule?.name ?? null);
    setStep(3);
  }

  return (
    <section className="pane pane-xl p-5 sm:p-8" aria-labelledby="onboard-title">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="eyebrow">Set up · step <span className="num">{step}</span> of 3</div>
        {step < 3 && <button type="button" className="btn btn-quiet btn-sm" disabled={busy} onClick={() => void skip()}>Skip for now</button>}
      </div>
      <div className="mt-3 flex gap-1.5" aria-hidden>
        {[1, 2, 3].map((i) => <span key={i} className={`h-1 flex-1 rounded-full ${i <= step ? "bg-ink" : "bg-fill-2"}`} />)}
      </div>

      {step === 1 && (
        <div className="mt-6">
          <h2 id="onboard-title" className="h2">What do you make?</h2>
          <p className="mt-2 text-ink-2">Pick up to five niches. We use them to find brands sponsoring creators like you.</p>
          <div className="mt-5 flex flex-wrap gap-2">
            {CATEGORIES.map((c) => {
              const on = categories.includes(c.slug);
              return (
                <button key={c.slug} type="button" className="chip" aria-pressed={on} disabled={!on && categories.length >= 5} onClick={() => setCategories(on ? categories.filter((x) => x !== c.slug) : [...categories, c.slug])}>
                  {c.name}
                </button>
              );
            })}
          </div>
          <div className="mt-6">
            <button type="button" className="btn btn-primary" disabled={categories.length === 0} onClick={() => setStep(2)}>Continue</button>
          </div>
        </div>
      )}

      {step === 2 && (
        <form
          className="mt-6"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <h2 id="onboard-title" className="h2">Where&apos;s your audience?</h2>
          <p className="mt-2 text-ink-2">Your main platform and niche — so alerts tell you which brands are paying creators like you.</p>
          <p className="mt-1 text-sm text-ink-3">Your size is optional. We only know another creator&apos;s size when their audience count is public, which most podcasts and newsletters don&apos;t publish, so your starter alert matches by niche, not size. You can add a size filter later.</p>
          <fieldset className="mt-5">
            <legend className="label">Main platform</legend>
            <div className="flex flex-wrap gap-2">
              {platforms.map((p) => <button key={p.id} type="button" className="chip" aria-pressed={platform === p.id} onClick={() => setPlatform(p.id)}>{p.name}</button>)}
              {others.length > 0 && (
                <select aria-label="Other platform" className="select w-auto py-1.5 text-sm" value={others.some((p) => p.id === platform) ? platform : ""} onChange={(e) => e.target.value && setPlatform(e.target.value)}>
                  <option value="">Other…</option>
                  {others.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              )}
            </div>
          </fieldset>
          <fieldset className="mt-5">
            <legend className="label">Audience size</legend>
            <div className="flex flex-wrap gap-2">
              {AUDIENCE_BANDS.map((b) => <button key={b.id} type="button" className="chip" aria-pressed={!audience.trim() && band === b.id} onClick={() => { setBand(b.id); setAudience(""); }}>{b.name}</button>)}
            </div>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <div>
                <label className="label" htmlFor="ob-aud">Or an exact number <span className="font-normal text-ink-3">(optional)</span></label>
                <input id="ob-aud" className="input num" inputMode="numeric" placeholder="e.g. 4,200" value={audience} onChange={(e) => setAudience(e.target.value)} />
              </div>
              <div>
                <label className="label" htmlFor="ob-name">Show or channel name <span className="font-normal text-ink-3">(optional)</span></label>
                <input id="ob-name" className="input" maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
              </div>
            </div>
          </fieldset>
          {error && <p role="alert" className="mt-4 text-sm text-bad">{error}</p>}
          <div className="mt-6 flex flex-wrap gap-2">
            <button type="submit" className="btn btn-primary" disabled={busy || (!band && !audience.trim())}>{busy && <span className="spinner" aria-hidden />}Create my first alert</button>
            <button type="button" className="btn btn-quiet" disabled={busy} onClick={() => setStep(1)}>Back</button>
          </div>
        </form>
      )}

      {step === 3 && (
        <div className="mt-6">
          <h2 id="onboard-title" className="h2">Get alerts the moment they happen</h2>
          <p className="mt-2 text-ink-2">
            {ruleName ? <>Your rule <b>“{ruleName}”</b> is on. </> : <>Your profile is saved. </>}
            Turn on notifications so a match reaches you in seconds. Without them, alerts arrive by email.
          </p>
          <div className="mt-5">
            <PushSetup compact />
          </div>
          <p className="mt-4 text-sm text-ink-3">On an iPhone? Notifications need the app on your Home Screen first — <PendingLink href="/install" className="underline underline-offset-4">see how</PendingLink>.</p>
          <div className="mt-6 flex flex-wrap gap-2">
            <button type="button" className="btn btn-ink" onClick={() => { markDone(); onDone(); }}>Go to my inbox</button>
          </div>
        </div>
      )}
    </section>
  );
}
