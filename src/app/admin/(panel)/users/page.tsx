import { PLANS, isPaidPlan } from "@/lib/plans";
import { requireAdmin } from "@/lib/admin/guard";
import { PAGE, adminUsers, userTotals } from "@/lib/admin/queries";
import { num, pageParam, param, timeAgo, requestTime } from "@/lib/admin/format";
import { FilterChip, Filters, Pager, Pill, Section, Stat, Table, When } from "../../_components/ui";
import { CompControls, DeleteUserButton } from "../../_components/forms";
import { CopyText } from "../../_components/client";

export const dynamic = "force-dynamic";

const FILTERS = ["all", "paying", "trial"] as const;

export default async function AdminUsers({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireAdmin("/admin/users");
  const sp = await searchParams;
  const q = param(sp, "q").trim().slice(0, 100);
  const filter = FILTERS.find((f) => f === param(sp, "f")) ?? "all";
  const page = pageParam(sp);
  const now = requestTime();
  const [rows, totals] = await Promise.all([adminUsers({ q: q || undefined, filter, page }), userTotals()]);
  const href = (o: { f?: string; q?: string }) => {
    const p = new URLSearchParams();
    const f = o.f ?? filter;
    if (f !== "all") p.set("f", f);
    const qq = o.q ?? q;
    if (qq) p.set("q", qq);
    const s = p.toString();
    return `/admin/users${s ? `?${s}` : ""}`;
  };
  const paying = Object.values(totals.byPlan).reduce((a, b) => a + b, 0);
  return (
    <>
      <section className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Stat label="Accounts" value={num(totals.users)} sub={`${num(totals.new7d)} in the last 7 days`} />
        <Stat label="In trial / comp" value={num(totals.trial)} sub="Pro via trialEndsAt" />
        <Stat label="Paying" value={num(paying)} sub="live subscriptions" tone={paying ? "ok" : undefined} />
        {(["scout", "pro", "studio"] as const).map((p) => (
          <Stat key={p} label={PLANS[p].name} value={num(totals.byPlan[p] ?? 0)} sub={`$${PLANS[p].monthly}/mo`} />
        ))}
      </section>

      <Section title="Users" aside="plan = newest live Stripe subscription · comp = Pro until users.trialEndsAt (the reverse trial uses the same field)">
        <Filters>
          {FILTERS.map((f) => (
            <FilterChip key={f} href={href({ f })} on={filter === f}>{f === "all" ? "Everyone" : f === "paying" ? "Paying" : "Trial / comp"}</FilterChip>
          ))}
          <form action="/admin/users" method="get" className="ml-auto flex items-center gap-1.5">
            {filter !== "all" && <input type="hidden" name="f" value={filter} />}
            <input name="q" defaultValue={q} placeholder="email or user id" className="input !w-56 !py-1.5 !text-sm" aria-label="Search users" />
            <button className="chip !px-3 !py-1.5 !text-xs" type="submit">Search</button>
          </form>
        </Filters>
        <Table
          head={["Email", "Plan", "Status", "Comp / trial", "Joined", "Last seen", "Devices", "Rules", "Follows", ""]}
          align={["left", "left", "left", "left", "left", "left", "right", "right", "right", "left"]}
          empty={q ? `No user matches “${q}”.` : "No users yet."}
          rows={rows.map((u) => {
            const trial = u.trialEndsAt && u.trialEndsAt.getTime() > now;
            return [
              <span key="e" className="block max-w-[16rem] break-all">
                <CopyText text={u.email} />
                <br />
                <span className="font-mono text-[10.5px] text-ink-3"><CopyText text={u.id} /></span>
                {u.emailOptOut ? <span className="ml-1 text-[10.5px] text-warn">email off</span> : null}
              </span>,
              u.plan && isPaidPlan(u.plan) ? <Pill key="p" tone="ok">{PLANS[u.plan].name}{u.interval === "year" ? " · yearly" : ""}</Pill> : trial ? <Pill key="p" tone="warn">Pro (trial)</Pill> : <span key="p" className="text-ink-3">Free</span>,
              u.status ? (
                <span key="s" className={u.status === "past_due" || u.status === "unpaid" ? "text-bad" : ""}>
                  {u.status}
                  {u.cancelAtPeriodEnd ? " · cancels" : ""}
                  {u.currentPeriodEnd ? <><br /><span className="text-ink-3">to {u.currentPeriodEnd.toISOString().slice(0, 10)}</span></> : null}
                </span>
              ) : (
                "—"
              ),
              <CompControls key="c" userId={u.id} compUntil={u.trialEndsAt ? u.trialEndsAt.toISOString() : null} />,
              <When key="j" at={u.createdAt} text={timeAgo(u.createdAt, now)} />,
              <When key="l" at={u.lastSeenAt} text={timeAgo(u.lastSeenAt, now)} />,
              num(u.devices),
              num(u.rules),
              num(u.follows),
              <span key="o" className="flex flex-col items-start gap-1">
                {u.onboardedAt ? <span className="text-xs text-ink-3">onboarded</span> : <span className="text-xs text-warn">not onboarded</span>}
                <DeleteUserButton userId={u.id} email={u.email} />
              </span>,
            ];
          })}
        />
        <Pager base={href({})} page={page} count={rows.length} limit={PAGE} />
      </Section>
    </>
  );
}
