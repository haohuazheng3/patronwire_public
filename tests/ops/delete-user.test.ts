import { beforeEach, describe, expect, it, vi } from "vitest";

/** Account deletion: every outside call (admin session, Stripe, Clerk, database) is replaced. */

const h = vi.hoisted(() => ({
  assertAdmin: vi.fn(async () => ({ via: "password", email: null })),
  db: vi.fn(),
  cancelSubscriptionNow: vi.fn(),
  stripeConfigured: vi.fn(() => true),
  clerkDeleteUser: vi.fn(),
  clerkClient: vi.fn(),
  isAdminEmail: vi.fn((email: string) => email === "owner@example.com"),
  logOps: vi.fn<(...a: unknown[]) => Promise<void>>(async () => {}),
  AdminAuthError: class AdminAuthError extends Error {},
}));

const { AdminAuthError } = h;

vi.mock("@/lib/admin/guard", () => ({ assertAdmin: h.assertAdmin, actor: () => "password", AdminAuthError: h.AdminAuthError }));
vi.mock("@/lib/db", async () => ({ db: h.db, hasDatabase: () => true, schema: await vi.importActual("@/lib/db/schema") }));
vi.mock("@/lib/billing", () => ({ cancelSubscriptionNow: h.cancelSubscriptionNow }));
vi.mock("@/lib/stripe", () => ({ stripeConfigured: h.stripeConfigured }));
vi.mock("@/lib/auth", () => ({ isAdminEmail: h.isAdminEmail }));
vi.mock("@clerk/nextjs/server", () => ({ clerkClient: h.clerkClient }));
vi.mock("@/lib/ops", () => ({ logOps: h.logOps }));
vi.mock("@/lib/admin/errorAlerts", () => ({ rearmErrorAlert: vi.fn() }));

import type { SQL } from "drizzle-orm";
import { getTableConfig, PgDialect, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@/lib/db/schema";
import { DELETED_TABLES, deleteUserData, type DeleteUserDeps, type LiveSubscription } from "@/lib/admin/deleteUser";
import { AdminError, userAction } from "@/lib/admin/actions";
import { UserActionSchema } from "@/lib/admin/schemas";

const USER = { id: "user_2abc", email: "Member@Example.com" };

function deps(over: Partial<DeleteUserDeps> = {}) {
  const order: string[] = [];
  const subs: LiveSubscription[] = [];
  const d: DeleteUserDeps = {
    assertAdmin: async () => {
      order.push("assertAdmin");
    },
    findUser: async (id) => {
      order.push("findUser");
      return id === USER.id ? USER : null;
    },
    isAdminAccount: () => false,
    liveSubscriptions: async () => {
      order.push("liveSubscriptions");
      return subs;
    },
    stripeReady: () => true,
    cancelNow: async (id) => {
      order.push(`cancel:${id}`);
      return "canceled";
    },
    deleteIdentity: async () => {
      order.push("deleteIdentity");
      return "deleted";
    },
    purge: async () => {
      order.push("purge");
      return { profiles: 1, alert_rules: 2, follows: 3, matches: 40, digests: 4, push_subscriptions: 1, notifications: 50, deals: 2, usage_counters: 3, subscriptions: 1, users: 1 };
    },
    ...over,
  };
  return { d, order, subs };
}

describe("deleteUserData", () => {
  it("no subscription: deletes the sign-in, then every row, in that order", async () => {
    const { d, order } = deps();
    const r = await deleteUserData(USER.id, {}, d);
    expect(order).toEqual(["assertAdmin", "findUser", "liveSubscriptions", "deleteIdentity", "purge"]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.deleted.users).toBe(1);
    expect(r.deleted.alert_rules).toBe(2);
    expect(r.identity).toBe("deleted");
    expect(r.subscriptionsEnded).toEqual([]);
    expect(r.notes.join(" ")).toMatch(/Stripe keeps the customer, invoices and payments/);
    // The privacy policy also covers analytics records, which only the analytics provider can delete.
    expect(r.notes[0]).toMatch(/Analytics records .* were not deleted/);
  });

  it("checks the admin session before reading anything", async () => {
    const { d, order } = deps({
      assertAdmin: async () => {
        throw new AdminAuthError("admin session required");
      },
    });
    await expect(deleteUserData(USER.id, {}, d)).rejects.toBeInstanceOf(AdminAuthError);
    expect(order).toEqual([]);
  });

  it("a live subscription is ended on Stripe first, then the account is deleted", async () => {
    const { d, order, subs } = deps();
    subs.push({ id: "sub_live", plan: "pro", status: "active" });
    const r = await deleteUserData(USER.id, {}, d);
    expect(order).toEqual(["assertAdmin", "findUser", "liveSubscriptions", "cancel:sub_live", "deleteIdentity", "purge"]);
    expect(r).toMatchObject({ ok: true, subscriptionsEnded: ["sub_live"] });
  });

  it("a subscription Stripe already ended counts as ended", async () => {
    const { d, subs } = deps({ cancelNow: async () => "ended" });
    subs.push({ id: "sub_gone", plan: "scout", status: "past_due" });
    expect(await deleteUserData(USER.id, {}, d)).toMatchObject({ ok: true, subscriptionsEnded: ["sub_gone"] });
  });

  it.each([
    ["the key may not cancel", { cancelNow: async () => "denied" as const }, /may not cancel subscriptions/],
    ["it belongs to another product", { cancelNow: async () => "foreign" as const }, /not a PatronWire subscription/],
    [
      "Stripe fails",
      {
        cancelNow: async () => {
          throw new Error("StripeConnectionError: socket hang up");
        },
      },
      /socket hang up/,
    ],
    ["Stripe is not configured", { stripeReady: () => false }, /Stripe is not configured/],
  ])("has live subscription — %s: nothing is deleted, not even the sign-in", async (_name, over, detail) => {
    const { d, order, subs } = deps(over as Partial<DeleteUserDeps>);
    subs.push({ id: "sub_live", plan: "studio", status: "active" });
    const r = await deleteUserData(USER.id, {}, d);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.reason).toBe("has live subscription");
    expect(r.detail).toMatch(detail);
    expect(r.detail).toContain("sub_live (studio, active)");
    expect(order).not.toContain("deleteIdentity");
    expect(order).not.toContain("purge");
  });

  it("two live subscriptions, the second cannot be ended: stops, and says which one was already ended", async () => {
    const { d, order, subs } = deps({ cancelNow: async (id) => (id === "sub_1" ? "canceled" : "denied") });
    subs.push({ id: "sub_1", plan: "pro", status: "active" }, { id: "sub_2", plan: "scout", status: "trialing" });
    const r = await deleteUserData(USER.id, {}, d);
    expect(r).toMatchObject({ ok: false, reason: "has live subscription", subscriptionsEnded: ["sub_1"] });
    expect(order).not.toContain("purge");
  });

  it("the sign-in cannot be deleted: no rows are removed, so the person does not come back as an empty account", async () => {
    const { d, order } = deps({
      deleteIdentity: async () => {
        throw new Error("Clerk: 500 Internal Server Error");
      },
    });
    const r = await deleteUserData(USER.id, {}, d);
    expect(r).toMatchObject({ ok: false, reason: "identity_failed" });
    expect(order).not.toContain("purge");
  });

  it("a sign-in that is already gone (an earlier, interrupted run) still gets its rows deleted", async () => {
    const { d, order } = deps({ deleteIdentity: async () => "missing" });
    const r = await deleteUserData(USER.id, {}, d);
    expect(r).toMatchObject({ ok: true, identity: "missing" });
    expect(order).toContain("purge");
  });

  it("an unknown id deletes nothing", async () => {
    const { d, order } = deps();
    expect(await deleteUserData("user_nobody", {}, d)).toMatchObject({ ok: false, reason: "not_found" });
    expect(order).toEqual(["assertAdmin", "findUser"]);
  });

  it("the typed email must be the account's email (case and surrounding spaces aside)", async () => {
    const wrong = deps();
    expect(await deleteUserData(USER.id, { confirmEmail: "someone-else@example.com" }, wrong.d)).toMatchObject({ ok: false, reason: "email_mismatch" });
    expect(wrong.order).toEqual(["assertAdmin", "findUser"]);
    const right = deps();
    expect(await deleteUserData(USER.id, { confirmEmail: "  member@example.COM " }, right.d)).toMatchObject({ ok: true });
  });

  it("refuses an admin's own account", async () => {
    const { d, order } = deps({ isAdminAccount: () => true });
    expect(await deleteUserData(USER.id, {}, d)).toMatchObject({ ok: false, reason: "admin_account" });
    expect(order).toEqual(["assertAdmin", "findUser"]);
  });

  it("a database failure while deleting surfaces as an error", async () => {
    const { d } = deps({
      purge: async () => {
        throw new Error("deadlock detected");
      },
    });
    await expect(deleteUserData(USER.id, {}, d)).rejects.toThrow("deadlock detected");
  });
});

describe("what the transaction deletes", () => {
  it("every table with a user_id column, and the users row", () => {
    const userTables = (Object.values(schema) as unknown[])
      .filter((t): t is PgTable => t instanceof PgTable)
      .map((t) => getTableConfig(t))
      .filter((t) => t.columns.some((c) => c.name === "user_id"))
      .map((t) => t.name);
    expect(userTables.length).toBeGreaterThanOrEqual(10);
    for (const name of userTables) expect(DELETED_TABLES, `${name} holds a user's rows and must be deleted with the account`).toContain(name);
    expect(DELETED_TABLES[DELETED_TABLES.length - 1]).toBe("users");
    for (const name of ["alert_rules", "follows", "deals", "push_subscriptions", "usage_counters", "subscriptions"]) expect(DELETED_TABLES).toContain(name);
  });
});

describe("with the real dependencies (Stripe, Clerk and the database replaced at the module boundary)", () => {
  interface Op {
    op: string;
    table?: string;
  }
  let ops: Op[];
  const wheres: Record<string, { sql: string; params: unknown[] }> = {};
  let userRows: { id: string; email: string }[];
  let subRows: LiveSubscription[];

  const tableName = (t: unknown) => (t instanceof PgTable ? getTableConfig(t).name : "?");
  function fakeDb() {
    const select = () => {
      let table = "";
      const q = {
        from: (t: unknown) => {
          table = tableName(t);
          return q;
        },
        where: (cond: SQL) => {
          const built = new PgDialect().sqlToQuery(cond);
          wheres[table] = { sql: built.sql, params: built.params };
          return q;
        },
        limit: async () => {
          ops.push({ op: "select", table });
          return table === "users" ? userRows : table === "subscriptions" ? subRows : [];
        },
      };
      return q;
    };
    const tx = {
      delete: (t: unknown) => ({
        where: async () => {
          ops.push({ op: "delete", table: tableName(t) });
          return { rowCount: tableName(t) === "users" ? 1 : 2 };
        },
      }),
    };
    return {
      select,
      transaction: async (fn: (t: typeof tx) => Promise<unknown>) => {
        ops.push({ op: "begin" });
        const out = await fn(tx);
        ops.push({ op: "commit" });
        return out;
      },
    };
  }

  beforeEach(() => {
    ops = [];
    userRows = [{ id: USER.id, email: "member@example.com" }];
    subRows = [];
    h.assertAdmin.mockClear();
    h.db.mockReset();
    h.db.mockImplementation(fakeDb);
    h.cancelSubscriptionNow.mockReset();
    h.cancelSubscriptionNow.mockImplementation(async (id: string) => {
      ops.push({ op: `stripe.cancel:${id}` });
      return "canceled";
    });
    h.stripeConfigured.mockReturnValue(true);
    h.clerkDeleteUser.mockReset();
    h.clerkDeleteUser.mockImplementation(async (id: string) => {
      ops.push({ op: `clerk.deleteUser:${id}` });
      return { id, deleted: true };
    });
    h.clerkClient.mockReset();
    h.clerkClient.mockImplementation(async () => ({ users: { deleteUser: h.clerkDeleteUser } }));
    h.logOps.mockClear();
  });

  it("cancels on Stripe, deletes the Clerk user, then deletes all rows inside one transaction, users last", async () => {
    subRows = [{ id: "sub_live", plan: "pro", status: "active" }];
    const r = await deleteUserData(USER.id);
    expect(r.ok).toBe(true);
    expect(h.assertAdmin).toHaveBeenCalledTimes(1);
    expect(h.cancelSubscriptionNow).toHaveBeenCalledWith("sub_live");
    expect(h.clerkDeleteUser).toHaveBeenCalledWith(USER.id);

    const names = ops.map((o) => (o.table ? `${o.op} ${o.table}` : o.op));
    expect(names.slice(0, 4)).toEqual(["select users", "select subscriptions", "stripe.cancel:sub_live", `clerk.deleteUser:${USER.id}`]);
    const begin = names.indexOf("begin");
    const commit = names.indexOf("commit");
    expect(begin).toBe(4);
    expect(commit).toBe(names.length - 1);
    expect(names.slice(begin + 1, commit)).toEqual(DELETED_TABLES.map((t) => `delete ${t}`));
    if (r.ok) {
      expect(r.deleted).toEqual({ ...Object.fromEntries(DELETED_TABLES.map((t) => [t, 2])), users: 1 });
    }
  });

  it("looks for every subscription Stripe has not ended — unpaid, incomplete and paused ones can still be billed", async () => {
    subRows = [{ id: "sub_unpaid", plan: "pro", status: "unpaid" }];
    expect(await deleteUserData(USER.id)).toMatchObject({ ok: true, subscriptionsEnded: ["sub_unpaid"] });
    expect(wheres.subscriptions.sql).toBe('("subscriptions"."user_id" = $1 and "subscriptions"."status" not in ($2, $3))');
    expect(wheres.subscriptions.params).toEqual([USER.id, "canceled", "incomplete_expired"]);
  });

  it("Clerk answering 404 (already deleted) is not a failure; any other Clerk error stops before the rows", async () => {
    h.clerkDeleteUser.mockRejectedValueOnce(Object.assign(new Error("Not Found"), { status: 404 }));
    expect(await deleteUserData(USER.id)).toMatchObject({ ok: true, identity: "missing" });

    ops = [];
    h.clerkDeleteUser.mockRejectedValueOnce(Object.assign(new Error("Too Many Requests"), { status: 429 }));
    const r = await deleteUserData(USER.id);
    expect(r).toMatchObject({ ok: false, reason: "identity_failed" });
    expect(ops.some((o) => o.op === "begin" || o.op === "delete")).toBe(false);
  });

  it("a subscription that cannot be ended: Clerk and the database are not touched", async () => {
    subRows = [{ id: "sub_live", plan: "pro", status: "active" }];
    h.cancelSubscriptionNow.mockResolvedValue("denied");
    const r = await deleteUserData(USER.id);
    expect(r).toMatchObject({ ok: false, reason: "has live subscription" });
    expect(h.clerkClient).not.toHaveBeenCalled();
    expect(ops.some((o) => o.op === "begin")).toBe(false);
  });

  it("refuses an ADMIN_EMAILS account", async () => {
    userRows = [{ id: "user_owner", email: "owner@example.com" }];
    expect(await deleteUserData("user_owner")).toMatchObject({ ok: false, reason: "admin_account" });
    expect(h.clerkClient).not.toHaveBeenCalled();
  });

  describe("the admin action behind the button", () => {
    const who = { via: "password" as const, email: null };

    it("the request must carry the typed email", () => {
      expect(UserActionSchema.safeParse({ action: "delete", userId: USER.id }).success).toBe(false);
      expect(UserActionSchema.safeParse({ action: "delete", userId: USER.id, confirm: "" }).success).toBe(false);
      expect(UserActionSchema.parse({ action: "delete", userId: USER.id, confirm: " member@example.com " })).toEqual({ action: "delete", userId: USER.id, confirm: "member@example.com" });
    });

    it("deletes and leaves an audit line with the id and row counts, not the email", async () => {
      const out = await userAction({ action: "delete", userId: USER.id, confirm: "member@example.com" }, who);
      expect(out).toMatchObject({ userId: USER.id, deleted: true, identity: "deleted" });
      expect(h.logOps).toHaveBeenCalledTimes(1);
      const [, , message, data] = h.logOps.mock.calls[0] as [string, string, string, Record<string, unknown>];
      expect(message).toBe(`admin: deleted account ${USER.id}`);
      expect(JSON.stringify([message, data])).not.toContain("member@example.com");
      expect(data.rows).toMatchObject({ users: 1 });
    });

    it("a wrong typed email → 422 and nothing happens", async () => {
      const e = await userAction({ action: "delete", userId: USER.id, confirm: "other@example.com" }, who).catch((x: unknown) => x);
      expect(e).toBeInstanceOf(AdminError);
      expect((e as AdminError).status).toBe(422);
      expect((e as AdminError).code).toBe("email_mismatch");
      expect(h.clerkClient).not.toHaveBeenCalled();
      expect(ops.some((o) => o.op === "begin")).toBe(false);
    });

    it("has live subscription → 409 with the subscription named; unknown user → 404; Clerk failure → 502", async () => {
      subRows = [{ id: "sub_live", plan: "pro", status: "active" }];
      h.cancelSubscriptionNow.mockResolvedValue("denied");
      const live = (await userAction({ action: "delete", userId: USER.id, confirm: "member@example.com" }, who).catch((x: unknown) => x)) as AdminError;
      expect(live.status).toBe(409);
      expect(live.code).toBe("has_live_subscription");
      expect(live.message).toContain("has live subscription");
      expect(live.message).toContain("sub_live");

      subRows = [];
      userRows = [];
      const missing = (await userAction({ action: "delete", userId: "user_x", confirm: "x@example.com" }, who).catch((x: unknown) => x)) as AdminError;
      expect(missing.status).toBe(404);

      userRows = [{ id: USER.id, email: "member@example.com" }];
      h.clerkDeleteUser.mockRejectedValueOnce(Object.assign(new Error("boom"), { status: 500 }));
      const clerk = (await userAction({ action: "delete", userId: USER.id, confirm: "member@example.com" }, who).catch((x: unknown) => x)) as AdminError;
      expect(clerk.status).toBe(502);
      expect(clerk.code).toBe("identity_failed");
    });

    it("when deletion stops after a plan was already ended, that is audited", async () => {
      subRows = [
        { id: "sub_1", plan: "pro", status: "active" },
        { id: "sub_2", plan: "scout", status: "active" },
      ];
      h.cancelSubscriptionNow.mockImplementation(async (id: string) => (id === "sub_1" ? "canceled" : "denied"));
      await userAction({ action: "delete", userId: USER.id, confirm: "member@example.com" }, who).catch(() => undefined);
      expect(h.logOps).toHaveBeenCalledTimes(1);
      const [, , message, data] = h.logOps.mock.calls[0] as [string, string, string, Record<string, unknown>];
      expect(message).toContain("account deletion stopped (has live subscription)");
      expect(data.subscriptionsEnded).toEqual(["sub_1"]);
    });
  });
});
