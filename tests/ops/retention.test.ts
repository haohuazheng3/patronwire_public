import { describe, expect, it } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import { RETENTION_STEPS } from "@/lib/intel/retention";

const dialect = new PgDialect();
const text = (name: string) => {
  const step = RETENTION_STEPS.find((s) => s.name === name);
  expect(step, name).toBeDefined();
  return dialect.sqlToQuery(step!.q).sql.replace(/\s+/g, " ");
};

describe("daily retention", () => {
  it("every step is a bounded delete", () => {
    for (const s of RETENTION_STEPS) {
      const q = dialect.sqlToQuery(s.q).sql;
      expect(q, s.name).toMatch(/^delete from /);
      expect(q, s.name).toMatch(/limit 20000\)$/);
    }
  });

  it("never deletes removal requests (opt_outs): they are what keeps a removal honoured", () => {
    for (const s of RETENTION_STEPS) expect(dialect.sqlToQuery(s.q).sql, s.name).not.toMatch(/opt_outs/);
  });

  it("purges stale or long-resolved error groups after 90 days", () => {
    const q = text("errorGroups");
    expect(q).toContain("delete from error_groups");
    expect(q).toContain("last_seen_at < now() - interval '90 days'");
    expect(q).toContain("resolved_at is not null and resolved_at < now() - interval '90 days'");
  });

  it("keeps the test inbox to 30 days and handled contact messages to a year", () => {
    expect(text("inboxMessages")).toContain("received_at < now() - interval '30 days'");
    const contact = text("contactMessages");
    expect(contact).toContain("handled_at < now() - interval '365 days'");
    expect(contact).not.toContain("created_at");
  });

  it("deletes finished matches after 180 days but never saved, pending or sending ones", () => {
    const q = text("matchesDone");
    expect(q).toContain("saved_at is null");
    expect(q).toContain("state in ('sent', 'digested', 'coalesced', 'skipped')");
    expect(q).not.toMatch(/'pending'|'sending'/);
    expect(q).toContain("created_at < now() - interval '180 days'");
    // After notifications (which reference matches by id).
    expect(RETENTION_STEPS.findIndex((s) => s.name === "matchesDone")).toBeGreaterThan(RETENTION_STEPS.findIndex((s) => s.name === "notifications"));
  });
});
