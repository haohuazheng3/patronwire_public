/**
 * A stand-in for the drizzle client in route and alert-engine tests: every query a test subject awaits is recorded
 * (in the order it runs) and answered by the test. It runs no SQL; a WHERE clause is kept as the text and parameters
 * drizzle would send, so a test can check which ids a statement names.
 */
import { getTableName, type SQL, type Table } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";

export interface DbCall {
  op: "select" | "insert" | "update" | "delete";
  table: string;
  set?: Record<string, unknown>;
  values?: unknown;
  where?: { sql: string; params: unknown[] };
  returning: boolean;
}

export type Answer = (call: DbCall) => unknown;

export interface FakeDb {
  db: Record<"select" | "selectDistinct" | "selectDistinctOn" | "insert" | "update" | "delete", (...args: unknown[]) => unknown>;
  calls: DbCall[];
  /** Calls of one kind on one table, in order. */
  of(op: DbCall["op"], table: string): DbCall[];
  reset(): void;
}

/** `answer` returns what the awaited query resolves to (rows; anything for a write), or throws to fail it. */
export function fakeDb(answer: Answer = () => []): FakeDb {
  const dialect = new PgDialect();
  const calls: DbCall[] = [];
  const chain = (call: DbCall) => {
    const run = () => {
      calls.push(call);
      return new Promise((resolve) => resolve(answer(call)));
    };
    const c: Record<string, unknown> = {
      from(t: Table) { call.table = getTableName(t); return c; },
      set(v: Record<string, unknown>) { call.set = v; return c; },
      values(v: unknown) { call.values = v; return c; },
      where(w: SQL | undefined) { if (w) call.where = dialect.sqlToQuery(w); return c; },
      returning() { call.returning = true; return c; },
      innerJoin: () => c,
      leftJoin: () => c,
      orderBy: () => c,
      limit: () => c,
      groupBy: () => c,
      onConflictDoNothing: () => c,
      onConflictDoUpdate: () => c,
      then: (ok: (v: unknown) => unknown, fail?: (e: unknown) => unknown) => run().then(ok, fail),
      catch: (fail: (e: unknown) => unknown) => run().catch(fail),
    };
    return c;
  };
  const start = (op: DbCall["op"]) => (t?: unknown) => chain({ op, table: t && op !== "select" ? getTableName(t as Table) : "", returning: false });
  return {
    db: { select: start("select"), selectDistinct: start("select"), selectDistinctOn: start("select"), insert: start("insert"), update: start("update"), delete: start("delete") },
    calls,
    of: (op, table) => calls.filter((x) => x.op === op && x.table === table),
    reset: () => void calls.splice(0),
  };
}

/** True when the statement's WHERE names every one of `ids` among its parameters. */
export function names(call: DbCall, ...ids: unknown[]): boolean {
  const params = call.where?.params ?? [];
  return ids.every((id) => params.includes(id));
}
