import { adminMutation } from "@/lib/admin/route";
import { ProgramActionSchema } from "@/lib/admin/schemas";
import { programAction } from "@/lib/admin/actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Program first-extraction review: {id, action: "approve" (→ verified) | "reject"}. */
export const POST = adminMutation(ProgramActionSchema, programAction, "/admin/review");
