import { adminMutation } from "@/lib/admin/route";
import { CandidateActionSchema } from "@/lib/admin/schemas";
import { candidateAction } from "@/lib/admin/actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Domain candidate review: {action:"promote", domain, name, slug, categories[]} | {action:"reject"|"infra"|"pending", domain}. */
export const POST = adminMutation(CandidateActionSchema, candidateAction, "/admin/review");
