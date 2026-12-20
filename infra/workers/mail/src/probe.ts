/**
 * Probe of the site's shallow health endpoint, run on demand by POST /probe (and by scheduled(), should a cron trigger
 * ever be attached).
 *
 * Shallow on purpose: GET /api/health checks configuration and the object store and never queries the database, so an
 * hourly caller does not keep it awake. A check fails when the answer is not HTTP 200, the JSON body's `ok` is not
 * `true`, or nothing answers within 15 seconds. One failed check is retried once before it counts, so a single
 * dropped connection never emails anyone.
 *
 * Alerting: one email when the site goes down, one more every 6 hours while it stays down, one when it is back.
 *
 * Everything the probe touches is passed in (fetch, mail, state, clock), so this file has no Cloudflare imports and
 * runs under plain Node in tests.
 */

export const PROBE_TIMEOUT_MS = 15_000;
export const RETRY_DELAY_MS = 5_000;
/** At most one "still down" email per 6 hours. */
export const REMIND_MS = 6 * 60 * 60 * 1000;
/** Hourly callers drift by seconds: without slack the reminder due at 6 h 00 would wait for the 7 h run. */
export const REMIND_SLACK_MS = 5 * 60 * 1000;
const BODY_LIMIT = 64_000;
const MAIL_BODY_LIMIT = 4_000;

export interface ProbeState {
  down: boolean;
  /** ISO time of the first failed run of the current outage. */
  since?: string;
  /** ISO time of the last alert email that was actually sent. */
  lastMail?: string;
}

export interface CheckResult {
  ok: boolean;
  /** HTTP status; 0 when nothing answered (timeout, DNS, TLS). */
  status: number;
  /** Start of the response body, or the error text. */
  detail: string;
}

export interface StateStore {
  load(): Promise<ProbeState | null>;
  save(state: ProbeState): Promise<void>;
}

export interface ProbeDeps {
  url: string;
  fetch: (url: string, init: { signal: AbortSignal; headers: Record<string, string>; redirect: "manual" }) => Promise<{ status: number; text(): Promise<string> }>;
  mail: (subject: string, text: string) => Promise<void>;
  state: StateStore;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
}

export type ProbeMail = "down" | "still-down" | "recovered" | null;

export interface ProbeOutcome {
  ok: boolean;
  status: number;
  attempts: number;
  mailed: ProbeMail;
}

/** One request. Never throws: every failure is a result. */
export async function checkOnce(deps: Pick<ProbeDeps, "url" | "fetch">): Promise<CheckResult> {
  try {
    // redirect: "manual" — a redirect is not a healthy answer (a parked domain or a login wall would follow to a 200).
    const res = await deps.fetch(deps.url, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS), headers: { "user-agent": "patronwire-mail-probe/1", accept: "application/json" }, redirect: "manual" });
    const body = (await res.text()).slice(0, BODY_LIMIT);
    let flag: unknown;
    try {
      flag = (JSON.parse(body) as { ok?: unknown } | null)?.ok;
    } catch {
      flag = undefined;
    }
    return { ok: res.status === 200 && flag === true, status: res.status, detail: body.slice(0, MAIL_BODY_LIMIT) };
  } catch (e) {
    return { ok: false, status: 0, detail: e instanceof Error ? `${e.name}: ${e.message}` : String(e) };
  }
}

/**
 * What to send and what to remember, from the previous state and this run's verdict. Pure.
 * `sent` tells whether the email went out: a failed send must not start the 6-hour clock or clear the outage,
 * so the next run tries again.
 */
export function decide(prev: ProbeState | null, ok: boolean, now: Date): { mail: ProbeMail; next: (sent: boolean) => ProbeState } {
  const was: ProbeState = prev ?? { down: false };
  const at = now.toISOString();
  if (ok) {
    if (!was.down) return { mail: null, next: () => ({ down: false }) };
    return { mail: "recovered", next: (sent) => (sent ? { down: false } : was) };
  }
  const since = was.down && was.since ? was.since : at;
  const last = was.down && was.lastMail ? Date.parse(was.lastMail) : NaN;
  if (!was.down || Number.isNaN(last)) return { mail: "down", next: (sent) => ({ down: true, since, ...(sent ? { lastMail: at } : {}) }) };
  if (now.getTime() - last >= REMIND_MS - REMIND_SLACK_MS) return { mail: "still-down", next: (sent) => ({ down: true, since, lastMail: sent ? at : was.lastMail }) };
  return { mail: null, next: () => ({ down: true, since, lastMail: was.lastMail }) };
}

function sameState(a: ProbeState | null, b: ProbeState): boolean {
  return !!a && a.down === b.down && a.since === b.since && a.lastMail === b.lastMail;
}

export async function runProbe(deps: ProbeDeps): Promise<ProbeOutcome> {
  const now = deps.now ?? (() => new Date());
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  let attempts = 1;
  let res = await checkOnce(deps);
  if (!res.ok) {
    await sleep(RETRY_DELAY_MS);
    attempts = 2;
    res = await checkOnce(deps);
  }

  // A state store that cannot be read counts as "no outage on record": worst case one extra email, never silence.
  const prev = await deps.state.load().catch((e) => {
    console.error("probe state load failed", e);
    return null;
  });
  const t = now();
  const verdict = decide(prev, res.ok, t);

  let sent = false;
  if (verdict.mail) {
    const what = res.status ? `HTTP ${res.status}` : "no response";
    const subject =
      verdict.mail === "recovered"
        ? "[PatronWire] recovered: /api/health is OK again"
        : verdict.mail === "down"
          ? `[PatronWire] DOWN: /api/health → ${what}`
          : `[PatronWire] still down: /api/health → ${what}`;
    const text =
      verdict.mail === "recovered"
        ? `GET ${deps.url} is healthy again.\n\nDown since: ${prev?.since ?? "unknown"}\nRecovered:  ${t.toISOString()}\n`
        : `GET ${deps.url} failed twice in a row from the mail worker's probe (${what}).\n\nDown since: ${verdict.next(false).since}\nChecked:    ${t.toISOString()}\nNext email: in 6 hours if it is still down, or when it recovers.\n\nResponse:\n${res.detail || "(empty)"}\n`;
    sent = await deps.mail(subject, text).then(
      () => true,
      (e) => {
        console.error("probe mail failed", e);
        return false;
      },
    );
  }

  const next = verdict.next(sent);
  // Written only on change: a healthy hour costs one read and no write.
  if (!sameState(prev, next) && (prev !== null || next.down)) {
    await deps.state.save(next).catch((e) => console.error("probe state save failed", e));
  }
  return { ok: res.ok, status: res.status, attempts, mailed: sent ? verdict.mail : null };
}
