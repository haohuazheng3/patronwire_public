import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { db, hasDatabase, schema } from "./db";

export type ErrorSource = "server" | "client" | "edge" | "cron" | "worker";

/**
 * Error inbox: every failure is grouped by fingerprint and counted, so /admin shows "what is broken, how often,
 * since when" instead of raw logs. Never throws. If the write itself fails, the report goes to the buffered inbox.
 *
 * This writes Neon at once, so it is only for callers that may wake the database anyway: the cycles, admin routes,
 * signed-in member routes, webhooks. Anything anonymous traffic can trigger (browser reports, public page renders —
 * instrumentation.ts) goes through bufferError in lib/admin/errorBuffer.ts instead, which never touches Neon.
 */
export async function recordError(
  source: ErrorSource,
  message: string,
  sample?: Record<string, unknown>,
  opts: { route?: string; severity?: "error" | "warn" } = {},
): Promise<void> {
  try {
    console.error(`[${source}] ${message}`, sample ? JSON.stringify(sample).slice(0, 2000) : "");
    // `next build` prerenders with production env on a CI runner: build-time failures stay in the build log.
    if (!hasDatabase() || process.env.NEXT_PHASE === "phase-production-build") return;
    const fingerprint = errorFingerprint(source, opts.route, message);
    await db()
      .insert(schema.errorGroups)
      .values({ fingerprint, source, severity: opts.severity ?? "error", route: opts.route ?? null, message: message.slice(0, 1000), sample: sample ?? null, count: 1 })
      .onConflictDoUpdate({
        target: schema.errorGroups.fingerprint,
        set: { count: sql`${schema.errorGroups.count} + 1`, lastSeenAt: new Date(), sample: sample ?? null, resolvedAt: null },
      });
  } catch (e) {
    console.error("[errors] failed to record error", e);
    // The database is what failed, usually the very thing being reported. Keep the report in the buffered inbox
    // (object store) so it is folded in, and the owner told, once the database answers again — otherwise an outage
    // would leave no trace outside the function log. Loaded on demand: that module imports this one.
    try {
      const { bufferError } = await import("./admin/errorBuffer");
      await bufferError({ source, message, sample: sample ?? null, route: opts.route ?? null, severity: opts.severity });
    } catch (e2) {
      console.error("[errors] failed to buffer the error as well", e2);
    }
  }
}

/** The error_groups key: source, route and the normalized message (the same for direct and buffered reports). */
export function errorFingerprint(source: string, route: string | null | undefined, message: string): string {
  return createHash("sha1").update(`${source}:${route ?? ""}:${errorFingerprintText(message)}`).digest("hex").slice(0, 24);
}

/** The text an error group is keyed on: numbers → "#", IPs → "<ip>", so one blip opens one group. */
export function errorFingerprintText(message: string): string {
  return message
    .replace(/(?<![\w:])[0-9a-f]{0,4}(?::[0-9a-f]{0,4}){2,7}(?::\d+)?(?![\w:])/gi, "<ip>")
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g, "<ip>")
    .replace(/\d+/g, "#")
    .slice(0, 300);
}

export function errorMessage(e: unknown): string {
  if (e instanceof Error) {
    const cause = (e as { cause?: unknown }).cause;
    if (cause instanceof Error && cause.message && !e.message.includes(cause.message)) {
      const head = e.message.startsWith("Failed query:") ? "Failed query" : e.message;
      return `${head}: ${cause.message}${e.message.startsWith("Failed query:") ? ` — ${e.message.slice(14, 160)}` : ""}`;
    }
    return e.message;
  }
  return typeof e === "string" ? e : JSON.stringify(e);
}
