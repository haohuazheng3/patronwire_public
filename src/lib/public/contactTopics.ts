/**
 * Contact form topics. `value` is what the form sends and must be one of the topics /api/contact accepts (its zod
 * enum: general, support, billing, data, partnership, press, bug); `label` is what people read. Pure, client-safe;
 * tests/public/contactTopics.test.ts posts every value through the route's schema so the two can't drift again.
 */
export const CONTACT_TOPICS = [
  { value: "general", label: "General question" },
  { value: "support", label: "Help with my account" },
  { value: "data", label: "Data correction" },
  { value: "billing", label: "Billing" },
  { value: "partnership", label: "Partnerships" },
  { value: "press", label: "Press" },
  { value: "bug", label: "Something is broken" },
] as const;

export type ContactTopic = (typeof CONTACT_TOPICS)[number]["value"];

export const DEFAULT_CONTACT_TOPIC: ContactTopic = "general";

/** Where the no-JS form post returns to (the route answers a form post with 303 → /contact?ok=1 or ?error=…). */
export const CONTACT_BACK = "/contact";

/** What a returning form post's query says: "sent", an error code, or nothing. */
export function contactResult(search: string): { kind: "sent" } | { kind: "error"; code: string } | null {
  let q: URLSearchParams;
  try {
    q = new URLSearchParams(search);
  } catch {
    return null;
  }
  if (q.get("ok") === "1") return { kind: "sent" };
  const err = q.get("error");
  return err ? { kind: "error", code: err.slice(0, 40) } : null;
}
