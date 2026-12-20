/**
 * Server errors → the error inbox (source "server"), grouped by route. Next.js calls onRequestError for every uncaught
 * error in a page render, route handler, server action or the proxy — public page renders included, so a broken
 * template hit by every crawler would otherwise write Neon on each request. Errors are therefore counted through
 * bufferError (lib/admin/errorBuffer.ts): in memory per instance, written to the object store at most once per few
 * minutes, folded into error_groups by the daily cycle or an admin visit. Neon never hears about them from here.
 * Build-time prerender errors stay in the build log; the Edge runtime is skipped (the buffer's store client and
 * fingerprint need Node).
 */
import type { Instrumentation } from "next";

export function register() {
  // Nothing to set up: no tracing exporter (FlowGlance + the error inbox are the observability stack).
}

/**
 * Requests that are not ours to fix. The site defines no Server Actions, so a POST carrying a Next-Action header is
 * a scanner (or a page of a framework version long gone); Next rejects it by throwing, which lands here.
 */
const NOT_OURS = /^Invalid Server Actions request|^Failed to find Server Action/;

export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (NOT_OURS.test(error instanceof Error ? error.message : String(error))) return;
  try {
    const [{ errorMessage }, { bufferError }] = await Promise.all([import("@/lib/errors"), import("@/lib/admin/errorBuffer")]);
    const e = error as (Error & { digest?: string }) | null;
    await bufferError({
      source: "server",
      message: errorMessage(error),
      sample: {
        digest: e?.digest ?? null,
        path: request.path.split("?")[0].slice(0, 300),
        method: request.method,
        routeType: context.routeType,
        renderSource: context.renderSource ?? null,
        revalidateReason: context.revalidateReason ?? null,
        stack: e?.stack?.split("\n").slice(0, 8).join("\n") ?? null,
      },
      route: context.routePath,
    });
  } catch (e) {
    console.error("[instrumentation] could not record error", e);
  }
};
