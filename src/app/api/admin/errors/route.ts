import { adminMutation } from "@/lib/admin/route";
import { ErrorActionSchema } from "@/lib/admin/schemas";
import { errorAction } from "@/lib/admin/actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Resolve or reopen an error group: {fingerprint, action: "resolve"|"reopen"}. */
export const POST = adminMutation(ErrorActionSchema, errorAction, "/admin/errors");
