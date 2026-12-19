import { adminMutation } from "@/lib/admin/route";
import { SponsorshipActionSchema } from "@/lib/admin/schemas";
import { sponsorshipAction } from "@/lib/admin/actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Disputed sponsorship: {id, action: "confirm" (→ active) | "hide" (→ hidden, retracted)}. */
export const POST = adminMutation(SponsorshipActionSchema, sponsorshipAction, "/admin/review");
