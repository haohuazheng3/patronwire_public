import { adminMutation } from "@/lib/admin/route";
import { UserActionSchema } from "@/lib/admin/schemas";
import { userAction } from "@/lib/admin/actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Comp Pro: {action:"comp", userId, days} extends users.trialEndsAt; {action:"end_comp", userId} ends it now. */
export const POST = adminMutation(UserActionSchema, userAction, "/admin/users");
