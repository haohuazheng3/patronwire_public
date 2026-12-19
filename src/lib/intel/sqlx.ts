/**
 * Array parameters for raw SQL. Drizzle expands a JS array interpolated into sql`` into "($1, $2, …)", which cannot
 * be cast to an array; sql.param() passes it as ONE parameter (node-postgres serialises it as an array literal).
 */
import { sql, type SQL } from "drizzle-orm";

export const bigintArray = (ids: readonly number[]): SQL => sql`${sql.param([...ids])}::bigint[]`;
export const textArray = (values: readonly string[]): SQL => sql`${sql.param([...values])}::text[]`;
