import { env } from "@/lib/env";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The VAPID public key browsers subscribe with. Served at run time (never a NEXT_PUBLIC_ value baked into the build),
 * so rotating the key needs no rebuild. No database. 404 while push is not configured.
 */
export function GET() {
  const publicKey = env.vapidPublicKey();
  if (!publicKey) return Response.json({ error: "push_not_configured" }, { status: 404, headers: { "cache-control": "no-store" } });
  return Response.json({ publicKey }, { headers: { "cache-control": "public, max-age=300, s-maxage=3600" } });
}
