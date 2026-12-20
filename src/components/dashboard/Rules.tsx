"use client";
/**
 * Alert rules: list (pause / resume / edit / delete, all optimistic) and the builder. The builder offers every alert
 * type but locks the ones above the member's plan (with the plan that has them), and every cadence but explains the
 * cap: a Free rule set to "instant" still goes out in the weekly digest.
 *
 * Webhooks (Slack, Discord, any https endpoint): a field in the builder on a plan that has them, a locked line naming
 * that plan otherwise. The saved URL never comes back to the browser (its path is a secret): the list shows the host
 * and the last characters, how the latest delivery went, and "Send test".
 */
import { useState } from "react";
import { AUDIENCE_BANDS, CATEGORIES, EVENT_KINDS, PLATFORMS } from "@/lib/intel/taxonomy";
import { PLANS, effectiveCadence, type Cadence } from "@/lib/plans";
import { EMPTY_FILTERS, describeFilters, kindAllowed, type RuleFilters } from "@/lib/alerts/rules";
import type { RuleView, RuleWebhookView } from "@/lib/alerts/types";
import { PendingLink } from "@/components/ui/PendingLink";
import { track } from "@/lib/track";
import { api, webhookPlan } from "./api";
import { limitText, relTime } from "./format";
import { LockIcon, PlusIcon } from "./icons";
import { useDash } from "./state";
import { useToast } from "./Toast";

const CADENCE_NAME: Record<Cadence, string> = { instant: "Instant", daily: "Daily digest", weekly: "Weekly digest" };
const HOOK_NAME: Record<RuleWebhookView["kind"], string> = { slack: "Slack", discord: "Discord", generic: "Webhook" };

/** How a rule's latest webhook delivery went, in a few words. */
function hookStatus(w: RuleWebhookView, planName: string): { text: string; bad: boolean } {
  if (!w.active) return { text: `paused on ${planName}`, bad: true };
  if (!w.last) return { text: "nothing sent yet", bad: false };
  if (w.last.status === "sent") return { text: `last delivered ${relTime(w.last.at)}`, bad: false };
  return { text: `last delivery ${w.last.status === "skipped" ? "skipped" : "failed"} ${relTime(w.last.at)}${w.last.error ? ` (${w.last.error})` : ""}`, bad: true };
}

export function Rules() {
  const { data, setData } = useDash();
  const toast = useToast();
  const [editing, setEditing] = useState<RuleView | "new" | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [testing, setTesting] = useState<string | null>(null);
  const plan = data.plan.id;
  const limit = data.plan.limits.rules;
  const used = data.rules.length;
  const full = limit != null && used >= limit;

  const setRules = (rules: RuleView[]) => setData((d) => ({ ...d, rules, plan: { ...d.plan, usage: { ...d.plan.usage, rules: rules.length } } }));

  async function togglePause(r: RuleView) {
    const before = data.rules;
    setRules(before.map((x) => (x.id === r.id ? { ...x, paused: !r.paused, effective: r.paused ? x.effective : false } : x)));
    const res = await api<{ rules: RuleView[] }>(`/api/rules/${encodeURIComponent(r.id)}`, "PATCH", { paused: !r.paused });
    if (!res.ok) {
      setRules(before);
      toast(`${res.message} Your change was undone.`, "error");
      return;
    }
    setRules(res.data.rules);
    toast(r.paused ? `“${r.name}” is back on.` : `“${r.name}” paused.`);
  }

  // Nothing to roll back: a test changes nothing here. The button shows progress at once and the answer is the
  // other side's own HTTP status.
  async function sendTest(r: RuleView) {
    if (testing) return;
    setTesting(r.id);
    const res = await api<{ ok: boolean; status: number | null; error: string | null }>(`/api/rules/${encodeURIComponent(r.id)}/webhook-test`, "POST");
    setTesting(null);
    if (!res.ok) return toast(`${res.message} No test was sent.`, "error");
    const where = r.webhook ? HOOK_NAME[r.webhook.kind] : "Webhook";
    if (res.data.ok) toast(`Test delivered: ${where} answered HTTP ${res.data.status}.`);
    else toast(`Test not delivered: ${res.data.error ?? "no answer"}.`, "error");
  }

  async function remove(r: RuleView) {
    setConfirmDelete(null);
    const before = data.rules;
    setRules(before.filter((x) => x.id !== r.id));
    const res = await api<{ rules: RuleView[] }>(`/api/rules/${encodeURIComponent(r.id)}`, "DELETE");
    if (!res.ok) {
      setRules(before);
      toast(`${res.message} The rule was not deleted.`, "error");
      return;
    }
    setRules(res.data.rules);
    toast(`Deleted “${r.name}”.`);
  }

  return (
    <div className="grid gap-4">
      <div className="pane flex flex-wrap items-center justify-between gap-3 p-4 sm:p-5">
        <div>
          <h2 className="h3">Alert rules</h2>
          <p className="mt-0.5 text-sm text-ink-3">
            <span className="num">{limitText(used, limit)}</span> rules on {PLANS[plan].name}
            {full && <> · <PendingLink href="/pricing?from=rules" className="font-medium text-accent-text underline underline-offset-4">Upgrade for more</PendingLink></>}
          </p>
        </div>
        <button type="button" className="btn btn-primary" disabled={full || editing === "new"} onClick={() => setEditing("new")}>
          <PlusIcon className="h-4 w-4" />New rule
        </button>
      </div>

      {editing === "new" && (
        <RuleBuilder
          initial={null}
          onCancel={() => setEditing(null)}
          onSaved={(rule) => {
            setRules([...data.rules, rule]);
            setEditing(null);
          }}
        />
      )}

      {data.rules.length === 0 && editing !== "new" ? (
        <div className="pane pane-xl p-8 text-center sm:p-10">
          <h3 className="h2">No rules yet</h3>
          <p className="mx-auto mt-3 max-w-md text-ink-2">A rule is a standing question: “tell me when a brand in my niche pays a creator my size”. Matches land in your inbox, and on your phone if you turn notifications on.</p>
        </div>
      ) : (
        <ul className="grid gap-3">
          {data.rules.map((r) =>
            editing !== null && editing !== "new" && editing.id === r.id ? (
              <li key={r.id}>
                <RuleBuilder
                  initial={r}
                  onCancel={() => setEditing(null)}
                  onSaved={(rule, rules) => {
                    setRules(rules ?? data.rules.map((x) => (x.id === rule.id ? rule : x)));
                    setEditing(null);
                  }}
                />
              </li>
            ) : (
              <li key={r.id} className="card p-4 sm:p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="font-semibold">{r.name}</h3>
                      {r.paused ? <span className="chip chip-static px-2 py-0.5 text-[11px]">Paused</span>
                        : !r.effective ? <span className="chip chip-static px-2 py-0.5 text-[11px] text-warn" title="Over your plan's rule limit: the oldest rules stay on">Not active on {PLANS[plan].name}</span>
                        : null}
                    </div>
                    <p className="mt-1 text-sm text-ink-2">{describeFilters(r.filters)}</p>
                    <p className="mt-1 text-xs text-ink-3">
                      {CADENCE_NAME[effectiveCadence(plan, "rule", r.cadence)]}
                      {effectiveCadence(plan, "rule", r.cadence) !== r.cadence && <> (set to {CADENCE_NAME[r.cadence].toLowerCase()}; {PLANS[plan].name} sends {CADENCE_NAME[effectiveCadence(plan, "rule", r.cadence)].toLowerCase()})</>}
                      {r.lastMatchedAt ? ` · last match ${relTime(r.lastMatchedAt)}` : " · no matches yet"}
                    </p>
                    {r.webhook && (
                      <p className="mt-1 text-xs text-ink-3">
                        <span className="font-medium text-ink-2">{HOOK_NAME[r.webhook.kind]}</span>{" "}
                        <span className="num break-all">{r.webhook.hint}</span>
                        {" · "}
                        <span className={hookStatus(r.webhook, PLANS[plan].name).bad ? "text-warn" : undefined}>{hookStatus(r.webhook, PLANS[plan].name).text}</span>
                      </p>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {r.webhook?.active && (
                      <button type="button" className="btn btn-quiet btn-sm" disabled={testing !== null} aria-busy={testing === r.id} onClick={() => void sendTest(r)}>
                        {testing === r.id && <span className="spinner" aria-hidden />}
                        {testing === r.id ? "Sending…" : "Send test"}
                      </button>
                    )}
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing(r)}>Edit</button>
                    <button type="button" className="btn btn-quiet btn-sm" onClick={() => void togglePause(r)}>{r.paused ? "Resume" : "Pause"}</button>
                    {confirmDelete === r.id ? (
                      <span className="flex items-center gap-1.5">
                        <button type="button" className="btn btn-sm bg-bad text-white" onClick={() => void remove(r)}>Delete</button>
                        <button type="button" className="btn btn-quiet btn-sm" onClick={() => setConfirmDelete(null)}>Keep</button>
                      </span>
                    ) : (
                      <button type="button" className="btn btn-quiet btn-sm text-bad" onClick={() => setConfirmDelete(r.id)}>Delete</button>
                    )}
                  </div>
                </div>
              </li>
            ),
          )}
        </ul>
      )}
    </div>
  );
}

function toggle<T>(xs: T[], x: T): T[] {
  return xs.includes(x) ? xs.filter((y) => y !== x) : [...xs, x];
}

export function RuleBuilder({ initial, onCancel, onSaved }: { initial: RuleView | null; onCancel: () => void; onSaved: (rule: RuleView, rules?: RuleView[]) => void }) {
  const { data } = useDash();
  const toast = useToast();
  const plan = data.plan.id;
  const [name, setName] = useState(initial?.name ?? "");
  const [f, setF] = useState<RuleFilters>(initial?.filters ?? { ...EMPTY_FILTERS, kinds: EVENT_KINDS.filter((k) => k.minPlan === "free").map((k) => k.id) });
  const [cadence, setCadence] = useState<Cadence>(initial?.cadence ?? (PLANS[plan].limits.ruleCadences[0] ?? "weekly"));
  const [keyword, setKeyword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // "keep": the rule's saved webhook stays as it is. "set": a URL typed here replaces it (or is the first one).
  // "off": no webhook (the saved one, if any, is removed on save).
  const [hook, setHook] = useState<"keep" | "set" | "off">(initial?.webhook ? "keep" : "off");
  const [hookUrl, setHookUrl] = useState("");
  const canHook = data.plan.limits.webhooks === true;
  const hookPlan = webhookPlan();
  const allowed = PLANS[plan].limits.ruleCadences;
  const effective = effectiveCadence(plan, "rule", cadence);

  const addKeyword = () => {
    const k = keyword.trim().toLowerCase();
    if (k.length < 2 || f.keywords.includes(k) || f.keywords.length >= 10) return setKeyword("");
    setF({ ...f, keywords: [...f.keywords, k.slice(0, 40)] });
    setKeyword("");
  };

  async function save() {
    setError(null);
    const url = hookUrl.trim();
    if (hook === "set" && !/^https:\/\/\S+$/i.test(url)) return setError("Webhook URL: paste the full URL, starting with https://");
    // Sent only when it changes: the saved URL is not in the browser to send back.
    const webhook = hook === "set" ? { webhookUrl: url } : hook === "off" && initial?.webhook ? { webhookUrl: null } : {};
    const body = { name: name.trim() || "My alert", filters: f, cadence, ...webhook };
    setBusy(true);
    const res = initial
      ? await api<{ rule: RuleView; rules: RuleView[] }>(`/api/rules/${encodeURIComponent(initial.id)}`, "PATCH", body)
      : await api<{ rule: RuleView }>("/api/rules", "POST", body);
    setBusy(false);
    if (!res.ok) {
      setError(res.message);
      return;
    }
    const rules = "rules" in res.data ? (res.data as { rules: RuleView[] }).rules : undefined;
    if (!initial) track("rule_saved", { kinds: f.kinds.length, bands: f.bands.length, cadence });
    onSaved(res.data.rule, rules);
    toast(initial ? "Rule saved." : "Rule created. Matches will appear in your inbox.");
  }

  return (
    <form
      className="pane grid gap-5 p-4 sm:p-6"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <div className="flex items-center justify-between gap-3">
        <h3 className="h3">{initial ? "Edit rule" : "New rule"}</h3>
        <button type="button" className="btn btn-quiet btn-sm" onClick={onCancel}>Cancel</button>
      </div>

      <div>
        <label className="label" htmlFor="rule-name">Name</label>
        <input id="rule-name" className="input" maxLength={80} placeholder="e.g. AI tools paying small podcasts" value={name} onChange={(e) => setName(e.target.value)} />
      </div>

      <fieldset>
        <legend className="label">Alert me about</legend>
        <div className="flex flex-wrap gap-2">
          {EVENT_KINDS.map((k) => {
            const ok = kindAllowed(plan, k.id);
            const on = f.kinds.includes(k.id);
            return (
              <button
                key={k.id}
                type="button"
                className="chip"
                aria-pressed={on}
                disabled={!ok && !on}
                title={ok ? k.describe : `${k.describe} Needs ${PLANS[k.minPlan].name}.`}
                onClick={() => setF({ ...f, kinds: toggle(f.kinds, k.id) })}
                style={!ok && !on ? { opacity: 0.55, cursor: "not-allowed" } : undefined}
              >
                {!ok && <LockIcon className="h-3.5 w-3.5" />}
                {k.name}
                {!ok && <span className="text-[10px] font-semibold uppercase tracking-wide">{PLANS[k.minPlan].name}</span>}
              </button>
            );
          })}
        </div>
        <p className="mt-2 text-xs text-ink-3">
          None selected = every type your plan includes.
          {EVENT_KINDS.some((k) => !kindAllowed(plan, k.id)) && <> Locked types come with a higher plan — <PendingLink href="/pricing?from=rule-builder" className="underline underline-offset-4">compare plans</PendingLink>.</>}
        </p>
      </fieldset>

      <fieldset>
        <legend className="label">Niches</legend>
        <div className="flex flex-wrap gap-2">
          {CATEGORIES.map((c) => (
            <button key={c.slug} type="button" className="chip" aria-pressed={f.categories.includes(c.slug)} onClick={() => setF({ ...f, categories: toggle(f.categories, c.slug) })}>{c.name}</button>
          ))}
        </div>
        <p className="mt-2 text-xs text-ink-3">None selected = any niche.</p>
      </fieldset>

      <div className="grid gap-5 md:grid-cols-2">
        <fieldset>
          <legend className="label">Platforms</legend>
          <div className="flex flex-wrap gap-2">
            {PLATFORMS.map((p) => (
              <button key={p.id} type="button" className="chip" aria-pressed={f.platforms.includes(p.id)} onClick={() => setF({ ...f, platforms: toggle(f.platforms, p.id) })}>{p.name}</button>
            ))}
          </div>
        </fieldset>
        <fieldset>
          <legend className="label">Sponsored creator&apos;s audience</legend>
          <div className="flex flex-wrap gap-2">
            {AUDIENCE_BANDS.map((b) => (
              <button key={b.id} type="button" className="chip" aria-pressed={f.bands.includes(b.id)} onClick={() => setF({ ...f, bands: toggle(f.bands, b.id) })}>{b.name}</button>
            ))}
          </div>
          <p className="mt-2 text-xs text-ink-3">
            None selected = any size. A size filter only matches creators whose audience count is public (such as a
            YouTube channel&apos;s subscriber count). Most podcasts and newsletters don&apos;t publish one and are &ldquo;size
            unknown&rdquo;, so a size filter skips their sponsorships. Brand and program alerts without a creator are not affected.
          </p>
        </fieldset>
      </div>

      <div className="grid gap-5 md:grid-cols-2">
        <div>
          <label className="label" htmlFor="rule-kw">Keywords <span className="font-normal text-ink-3">(any of them)</span></label>
          <div className="flex gap-2">
            <input
              id="rule-kw"
              className="input"
              maxLength={40}
              placeholder="e.g. productivity"
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === ",") {
                  e.preventDefault();
                  addKeyword();
                }
              }}
            />
            <button type="button" className="btn btn-ghost" onClick={addKeyword}>Add</button>
          </div>
          {f.keywords.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-2">
              {f.keywords.map((k) => (
                <button key={k} type="button" className="chip" onClick={() => setF({ ...f, keywords: f.keywords.filter((x) => x !== k) })} aria-label={`Remove ${k}`}>{k} ×</button>
              ))}
            </div>
          )}
        </div>
        <div>
          <label className="label" htmlFor="rule-min">Minimum program payout <span className="font-normal text-ink-3">(USD)</span></label>
          <input
            id="rule-min"
            className="input num"
            inputMode="numeric"
            placeholder="Any"
            value={f.minPayoutUsd ?? ""}
            onChange={(e) => {
              const n = Number(e.target.value.replace(/[^0-9]/g, ""));
              setF({ ...f, minPayoutUsd: e.target.value.trim() === "" || !Number.isFinite(n) ? null : Math.min(n, 1_000_000) });
            }}
          />
          <p className="mt-1 text-xs text-ink-3">Applies to programs and campaigns with a stated payout.</p>
        </div>
      </div>

      <fieldset>
        <legend className="label">How fast</legend>
        <div className="flex flex-wrap gap-2">
          {(["instant", "daily", "weekly"] as Cadence[]).map((c) => (
            <button key={c} type="button" className="chip" aria-pressed={cadence === c} onClick={() => setCadence(c)}>
              {!allowed.includes(c) && <LockIcon className="h-3.5 w-3.5" />}
              {CADENCE_NAME[c]}
            </button>
          ))}
        </div>
        <p className="mt-2 text-xs text-ink-3">
          {effective === cadence
            ? cadence === "instant" ? "A push (or email) the moment it matches, outside your quiet hours." : `One email with everything that matched, at your digest hour${cadence === "weekly" ? " on Mondays" : ""}.`
            : <>{PLANS[plan].name} sends rule alerts as a {CADENCE_NAME[effective].toLowerCase()}. Your choice is kept and applies as soon as you <PendingLink href="/pricing?from=cadence" className="underline underline-offset-4">upgrade</PendingLink>.</>}
        </p>
      </fieldset>

      <fieldset>
        <legend className="label">Also post to Slack, Discord or a webhook</legend>
        {hook === "keep" && initial?.webhook ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm text-ink-2">
              {canHook ? "Posting to" : `Paused on ${PLANS[plan].name}:`} <span className="num break-all">{initial.webhook.hint}</span>
            </span>
            {canHook && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setHook("set")}>Replace URL</button>}
            <button type="button" className="btn btn-quiet btn-sm text-bad" onClick={() => setHook("off")}>Remove</button>
          </div>
        ) : canHook ? (
          <>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" className="h-4 w-4 accent-[var(--accent)]" checked={hook === "set"} onChange={(e) => setHook(e.target.checked ? (initial?.webhook && !hookUrl.trim() ? "keep" : "set") : "off")} />
              Post this rule&apos;s alerts to a webhook as well
            </label>
            {hook === "set" && (
              <div className="mt-3">
                <label className="sr-only" htmlFor="rule-hook">Webhook URL</label>
                <input id="rule-hook" className="input" type="url" inputMode="url" autoComplete="off" spellCheck={false} maxLength={500} placeholder="https://hooks.slack.com/services/…" value={hookUrl} onChange={(e) => setHookUrl(e.target.value)} />
              </div>
            )}
            <p className="mt-2 text-xs text-ink-3">
              A Slack incoming-webhook URL, a Discord webhook URL, or any https address that accepts a JSON POST. Alerts
              still reach your inbox, phone and email as before.{initial?.webhook && hook === "off" && " The saved webhook is removed when you save."}
            </p>
          </>
        ) : (
          <p className="flex items-start gap-2 text-sm text-ink-2">
            <LockIcon className="mt-0.5 h-4 w-4 shrink-0 text-ink-3" />
            <span>
              {initial?.webhook && hook === "off" ? "The saved webhook is removed when you save. " : null}
              Slack, Discord and webhook delivery {hookPlan ? `comes with ${PLANS[hookPlan].name}` : "is not part of your plan"}. You&apos;re on {PLANS[plan].name}.{" "}
              <PendingLink href="/pricing?from=webhook" className="font-medium text-accent-text underline underline-offset-4">Compare plans</PendingLink>
            </span>
          </p>
        )}
      </fieldset>

      {error && <p role="alert" className="text-sm text-bad">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className="btn btn-primary" disabled={busy}>{busy && <span className="spinner" aria-hidden />}{initial ? "Save rule" : "Create rule"}</button>
        <button type="button" className="btn btn-quiet" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}
