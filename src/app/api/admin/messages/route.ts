import { adminMutation } from "@/lib/admin/route";
import { MessageActionSchema } from "@/lib/admin/schemas";
import { messageAction } from "@/lib/admin/actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Contact messages and removal requests: {kind, id, action: "handle"|"reopen"|"hide_target", outcome?}. */
export const POST = adminMutation(MessageActionSchema, messageAction, "/admin/messages");
