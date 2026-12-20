/**
 * Input schemas for every admin mutation (/api/admin/*). Admin forms post JSON from client components; the same
 * schemas accept form posts (no-JS fallback), so booleans and numbers are coerced from strings.
 */
import { z } from "zod";
import { CATEGORIES } from "@/lib/intel/taxonomy";

const CATEGORY_SLUGS = CATEGORIES.map((c) => c.slug) as [string, ...string[]];

/** "true" / "on" / "1" → true, "false" / "off" / "0" / "" → false (form posts); booleans pass through. */
const boolish = z.preprocess((v) => {
  if (typeof v === "boolean") return v;
  if (typeof v === "string") {
    const s = v.trim().toLowerCase();
    if (["true", "on", "1", "yes"].includes(s)) return true;
    if (["false", "off", "0", "no", ""].includes(s)) return false;
  }
  return v;
}, z.boolean());

/** One value or several (form posts repeat the field; JSON sends an array). */
const stringList = z.preprocess((v) => (v == null ? [] : Array.isArray(v) ? v : [v]), z.array(z.string()));

const id = z.coerce.number().int().positive();

/** A registrable domain, lower-case ("notion.so", "bbc.co.uk"). */
export const domainSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(253)
  .regex(/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/, "not a domain");

export const slugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(1)
  .max(80)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "lower-case letters, digits and single dashes");

export const ErrorActionSchema = z.object({
  fingerprint: z.string().trim().min(1).max(64).regex(/^[a-z0-9]+$/i),
  action: z.enum(["resolve", "reopen"]),
});

export const CandidateActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("promote"),
    domain: domainSchema,
    name: z.string().trim().min(1).max(120),
    slug: slugSchema,
    categories: stringList.pipe(z.array(z.enum(CATEGORY_SLUGS)).max(5)),
  }),
  z.object({ action: z.literal("reject"), domain: domainSchema }),
  z.object({ action: z.literal("infra"), domain: domainSchema }),
  z.object({ action: z.literal("pending"), domain: domainSchema }),
]);

export const ProgramActionSchema = z.object({ id, action: z.enum(["approve", "reject"]) });

export const SponsorshipActionSchema = z.object({ id, action: z.enum(["confirm", "hide"]) });

export const TOS_STATUSES = ["allowed", "ambiguous", "rss_only", "prohibited"] as const;

export const SourceUpdateSchema = z
  .object({
    key: z.string().trim().min(1).max(60).regex(/^[a-z0-9_]+$/),
    enabled: boolish.optional(),
    tosStatus: z.enum(TOS_STATUSES).optional(),
    notes: z.string().max(2000).nullable().optional(),
  })
  .refine((v) => v.enabled !== undefined || v.tosStatus !== undefined || v.notes !== undefined, "nothing to change");

export const UserActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("comp"), userId: z.string().trim().min(1).max(100), days: z.coerce.number().int().min(1).max(366) }),
  z.object({ action: z.literal("end_comp"), userId: z.string().trim().min(1).max(100) }),
  /** Erase the account. `confirm` is the account's email as the admin typed it: the server compares it again. */
  z.object({ action: z.literal("delete"), userId: z.string().trim().min(1).max(100), confirm: z.string().trim().min(3).max(200) }),
]);

export const MessageActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("handle"), kind: z.enum(["contact", "opt_out"]), id, outcome: z.string().trim().max(200).optional() }),
  z.object({ action: z.literal("reopen"), kind: z.enum(["contact", "opt_out"]), id }),
  /** Opt-out: hide the PatronWire page the request points at (/creators/<slug> or /brands/<slug>). */
  z.object({ action: z.literal("hide_target"), kind: z.literal("opt_out"), id }),
]);

export type CandidateAction = z.infer<typeof CandidateActionSchema>;
export type MessageAction = z.infer<typeof MessageActionSchema>;

export { slugify, nameFromDomain, ownPageTarget } from "./text";
