import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe as suite, expect, it, vi } from "vitest";

/**
 * What the dashboard shows for CSV export and webhooks on each plan, rendered on the server (no browser, no clicks):
 * a plan without the feature gets a locked line that names the plan that has it, never a control that would fail.
 */

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }) }));
vi.mock("@/components/ui/PendingLink", () => ({
  PendingLink: (p: { href: string; className?: string; children?: ReactNode }) => createElement("a", { href: p.href, className: p.className }, p.children),
}));
vi.mock("@/lib/track", () => ({ track: () => {} }));

import { describe as describeFailure } from "@/components/dashboard/api";
import { Following } from "@/components/dashboard/Following";
import { RuleBuilder, Rules } from "@/components/dashboard/Rules";
import { DashCtx, type Dash } from "@/components/dashboard/state";
import { EMPTY_FILTERS } from "@/lib/alerts/rules";
import type { DashboardData, FollowView, RuleView } from "@/lib/alerts/types";
import { PLANS, type PlanId } from "@/lib/plans";

const follow: FollowView = { targetType: "brand", id: 1, slug: "acme", name: "Acme", sub: "acme.com", effective: true, removed: false, createdAt: "2026-12-01T00:00:00.000Z" };
const rule = (webhook: RuleView["webhook"]): RuleView => ({
  id: "rl_1", name: "AI tools paying podcasts", filters: { ...EMPTY_FILTERS }, cadence: "instant", paused: false, effective: true, lastMatchedAt: null,
  createdAt: "2026-12-01T00:00:00.000Z", webhook,
});
const hook = (over: Partial<NonNullable<RuleView["webhook"]>> = {}): NonNullable<RuleView["webhook"]> => ({ host: "hooks.slack.com", hint: "hooks.slack.com/…a1B2", kind: "slack", active: true, last: null, ...over });

function data(plan: PlanId, over: { exportsUsed?: number; follows?: FollowView[]; rules?: RuleView[] } = {}): DashboardData {
  const l = PLANS[plan].limits;
  return {
    settings: {} as DashboardData["settings"],
    plan: {
      id: plan, name: PLANS[plan].name, interval: null, status: null, currentPeriodEnd: null, cancelAtPeriodEnd: false, trialEndsAt: null,
      limits: { rules: l.rules, brandFollows: Number.isFinite(l.brandFollows) ? l.brandFollows : null, creatorFollows: null, outlets: l.outlets, deals: null, exports: l.exportsPerMonth, webhooks: l.webhooks },
      usage: { rules: over.rules?.length ?? 0, brandFollows: over.follows?.length ?? 1, creatorFollows: 0, outlets: 0, deals: 0, exports: over.exportsUsed ?? 0 },
    },
    rules: over.rules ?? [],
    follows: over.follows ?? [follow],
    deals: [], profiles: [], devices: [],
    inbox: { items: [], nextCursor: null } as unknown as DashboardData["inbox"],
  };
}

function render(d: DashboardData, node: ReactNode): string {
  const value = { data: d, setData: () => {}, go: () => {}, inbox: {}, setInbox: () => {}, focus: null, clearFocus: () => {} } as unknown as Dash;
  return renderToStaticMarkup(createElement(DashCtx.Provider, { value }, node));
}
/** Markup without tags, as a reader sees it. */
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ");

suite("Following: Export CSV", () => {
  it.each(["free", "scout"] as const)("%s: a locked line naming the plan that has exports, and no export control", (plan) => {
    const html = render(data(plan), createElement(Following));
    const t = text(html);
    expect(t).toContain(`comes with ${PLANS.pro.name} ( 10 a month)`);
    expect(t).toContain(`You're on ${PLANS[plan].name}.`);
    expect(html).toContain('href="/pricing?from=export"');
    expect(html).not.toContain("Export CSV");
    expect(html).not.toContain('id="export-list"');
  });

  it("Pro: the control, both kinds of list, and what is left this month", () => {
    const html = render(data("pro", { exportsUsed: 3 }), createElement(Following));
    const t = text(html);
    expect(html).toContain('id="export-list"');
    expect(t).toContain("Brands I follow");
    expect(t).toContain("AI tools");
    expect(t).toContain("Export CSV");
    expect(t).toContain("7 of 10 exports left this month on Pro");
    expect(html).not.toMatch(/<button[^>]*disabled[^>]*>(?:(?!<\/button>).)*Export CSV/);
  });

  it("Studio: fifty a month", () => {
    expect(text(render(data("studio", { exportsUsed: 0 }), createElement(Following)))).toContain("50 of 50 exports left this month on Studio");
  });

  it("the month's exports used: the button is off and the line says when it resets", () => {
    const html = render(data("pro", { exportsUsed: 10 }), createElement(Following));
    expect(text(html)).toContain("You've used all 10 exports on Pro this month. They reset on the 1st.");
    expect(html).toMatch(/<button[^>]*disabled[^>]*>(?:(?!<\/button>).)*Export CSV/);
  });

  it("nothing followed yet: the followed-brands export is off, with the way out", () => {
    const html = render(data("pro", { follows: [] }), createElement(Following));
    expect(html).toMatch(/<button[^>]*disabled[^>]*>(?:(?!<\/button>).)*Export CSV/);
    expect(text(html)).toContain("Follow a brand first, or pick a niche.");
  });
});

suite("Rules: webhooks", () => {
  it("the list shows where a rule posts, how the last delivery went, and Send test", () => {
    const at = new Date(Date.now() - 2 * 3_600_000).toISOString();
    const html = render(data("studio", { rules: [rule(hook({ last: { status: "failed", at, error: "HTTP 404" } }))] }), createElement(Rules));
    const t = text(html);
    expect(t).toContain("Slack hooks.slack.com/…a1B2");
    expect(t).toContain("last delivery failed 2 h ago (HTTP 404)");
    expect(t).toContain("Send test");
  });

  it("a delivered webhook, and one nothing was sent to yet", () => {
    const at = new Date(Date.now() - 5 * 60_000).toISOString();
    expect(text(render(data("studio", { rules: [rule(hook({ last: { status: "sent", at, error: null } }))] }), createElement(Rules)))).toContain("last delivered 5 min ago");
    expect(text(render(data("studio", { rules: [rule(hook())] }), createElement(Rules)))).toContain("nothing sent yet");
  });

  it("after a downgrade the webhook is shown as paused on the plan, with no Send test", () => {
    const html = render(data("pro", { rules: [rule(hook({ active: false }))] }), createElement(Rules));
    expect(text(html)).toContain("paused on Pro");
    expect(html).not.toContain("Send test");
  });

  it("a rule without a webhook shows neither", () => {
    const html = render(data("studio", { rules: [rule(null)] }), createElement(Rules));
    expect(html).not.toContain("Send test");
    expect(html).not.toContain("hooks.slack.com");
  });

  const builder = (plan: PlanId, initial: RuleView | null) => render(data(plan), createElement(RuleBuilder, { initial, onCancel: () => {}, onSaved: () => {} }));

  it.each(["free", "scout", "pro"] as const)("the builder on %s: a locked line naming Studio, and no field", (plan) => {
    const html = builder(plan, null);
    const t = text(html);
    expect(t).toContain("Slack, Discord and webhook delivery comes with Studio.");
    expect(t).toContain(`You're on ${PLANS[plan].name}.`);
    expect(html).toContain('href="/pricing?from=webhook"');
    expect(html).not.toContain('type="checkbox"');
    expect(html).not.toContain('id="rule-hook"');
  });

  it("the builder on Studio: the switch, and the field only once it is on", () => {
    const html = builder("studio", null);
    expect(html).toContain('type="checkbox"');
    expect(text(html)).toContain("Post this rule's alerts to a webhook as well");
    expect(html).not.toContain('id="rule-hook"');
    expect(html).not.toContain("comes with Studio");
  });

  it("editing a rule that has a webhook: the hint with Replace and Remove, never the URL; on Pro only Remove", () => {
    const studio = builder("studio", rule(hook()));
    expect(text(studio)).toContain("Posting to hooks.slack.com/…a1B2");
    expect(studio).toContain("Replace URL");
    expect(studio).toContain("Remove");
    const pro = builder("pro", rule(hook({ active: false })));
    expect(text(pro)).toContain("Paused on Pro: hooks.slack.com/…a1B2");
    expect(pro).not.toContain("Replace URL");
    expect(pro).toContain("Remove");
  });
});

suite("a 402 about a plan feature reads as a sentence, not “0/0”", () => {
  it("webhooks", () => {
    expect(describeFailure(402, { error: "limit", limit: 0, used: 0, plan: "pro", feature: "webhooks" })).toBe("Slack, Discord and webhook delivery comes with Studio. You're on Pro.");
  });

  it("exports: not on the plan, and used up", () => {
    expect(describeFailure(402, { error: "limit", limit: 0, used: 0, plan: "scout", feature: "exports" })).toBe("CSV export comes with Pro. You're on Scout.");
    expect(describeFailure(402, { error: "limit", limit: 10, used: 10, plan: "pro", feature: "exports" })).toBe("You've used all 10 CSV exports on Pro this month. They reset on the 1st.");
  });

  it("a count limit keeps its wording", () => {
    expect(describeFailure(402, { error: "limit", limit: 3, used: 3, plan: "scout" })).toBe("That's the limit on Scout (3/3). Upgrade for more.");
  });
});
