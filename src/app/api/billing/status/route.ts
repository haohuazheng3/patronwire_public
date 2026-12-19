import { ensureUser } from "@/lib/auth";
import { billingStatus } from "@/lib/billing";
import { recordError, errorMessage } from "@/lib/errors";
import { json } from "@/lib/billing/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET → the signed-in person's plan and subscription (lib/billing/types.ts BillingStatus), or { signedIn: false }.
 * Read by the pricing buttons and the plan panel; signed-out visitors never reach the database (Clerk answers first).
 */
export async function GET() {
  let userId: string | null = null;
  try {
    const u = await ensureUser();
    if (!u) return json({ signedIn: false });
    userId = u.id;
    return json(await billingStatus(u.id));
  } catch (e) {
    await recordError("server", `billing status failed: ${errorMessage(e)}`, { userId }, { route: "/api/billing/status" });
    return json({ error: "status_failed", message: "Couldn't load your plan. Try again in a moment." }, 502);
  }
}
