import { Pool, type PoolConfig } from "pg";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { attachDatabasePool } from "@vercel/functions";
import * as schema from "./schema";

export { schema };

let _db: NodePgDatabase<typeof schema> | null = null;

/**
 * Neon Postgres through its pooler (DATABASE_URL). One small pool per function instance, created on first use so
 * importing at build time never connects; on Vercel the pool is attached to the instance so idle connections are
 * closed before it freezes.
 */
export function db(): NodePgDatabase<typeof schema> {
  if (_db) return _db;
  const url = process.env.DATABASE_URL;
  if (!url || url.startsWith("[")) throw new Error("DATABASE_URL is not set");
  const pool = new Pool(poolConfig(url));
  pool.on("error", (e) => console.warn(`[db] idle connection closed: ${e.message}`));
  if (process.env.VERCEL) attachDatabasePool(pool);
  _db = drizzle(pool, { schema });
  return _db;
}

export function poolConfig(url: string): PoolConfig {
  const host = new URL(url).hostname;
  const local = host === "localhost" || host === "127.0.0.1";
  return {
    connectionString: url,
    // 2 per instance: Neon free allows ~100 pooled clients per compute; many warm instances add up.
    max: Number(process.env.DATABASE_POOL_MAX) || (local ? 8 : 2),
    idleTimeoutMillis: 5_000,
    connectionTimeoutMillis: 10_000,
    maxLifetimeSeconds: 600,
    keepAlive: true,
    statement_timeout: 15_000,
    query_timeout: 20_000,
    ssl: local ? false : { rejectUnauthorized: true },
  };
}

export function hasDatabase(): boolean {
  const url = process.env.DATABASE_URL;
  return Boolean(url && !url.startsWith("["));
}
