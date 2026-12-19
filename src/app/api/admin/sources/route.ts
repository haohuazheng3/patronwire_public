import { adminMutation } from "@/lib/admin/route";
import { SourceUpdateSchema } from "@/lib/admin/schemas";
import { sourceUpdate } from "@/lib/admin/actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Source kill switch and terms: {key, enabled?, tosStatus?, notes?}. enabled=false hides its evidence at the next publish. */
export const POST = adminMutation(SourceUpdateSchema, sourceUpdate, "/admin/sources");
