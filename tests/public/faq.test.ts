/**
 * The general FAQ answers the questions people (and answer engines) ask about the product itself, with figures read
 * from lib/plans.ts and no claim the product cannot back: no user counts, reviews or other social proof.
 */
import { describe, expect, it } from "vitest";
import { GENERAL_FAQ, HOME_FAQ } from "@/content/faq";
import { CONTACT_EMAIL } from "@/content/site";
import { PAID_PLANS, PLANS, REFUND_DAYS, REVERSE_TRIAL_DAYS } from "@/lib/plans";
import { PUBLIC_DELAY_DAYS } from "@/lib/readmodel/types";
import { faqLd } from "@/lib/seo/jsonld";

const answer = (q: string) => GENERAL_FAQ.find((x) => x.q === q)?.a ?? "";

describe("general FAQ", () => {
  it("has the brand-level questions, first", () => {
    const first = GENERAL_FAQ.slice(0, 6).map((x) => x.q);
    expect(first).toEqual([
      "What is PatronWire?",
      "Who is PatronWire for?",
      "How much does PatronWire cost?",
      "Is PatronWire free?",
      "Is PatronWire legit and safe?",
      "How is PatronWire different?",
    ]);
  });

  it("asks each question once and answers it in a sentence or more", () => {
    const qs = GENERAL_FAQ.map((x) => x.q);
    expect(new Set(qs).size).toBe(qs.length);
    for (const x of GENERAL_FAQ) expect(x.a.length, x.q).toBeGreaterThan(60);
  });

  it("quotes every paid plan's monthly and yearly price from plans.ts", () => {
    const a = answer("How much does PatronWire cost?");
    for (const id of PAID_PLANS) expect(a).toContain(`${PLANS[id].name} at $${PLANS[id].monthly} a month ($${PLANS[id].yearly} a year)`);
    expect(a).toContain("There is a free plan");
    expect(a).toContain(`${REVERSE_TRIAL_DAYS} days of Pro without a card`);
  });

  it("describes the free plan with its real limits", () => {
    const a = answer("Is PatronWire free?");
    const f = PLANS.free.limits;
    expect(a.startsWith("Yes")).toBe(true);
    expect(a).toContain(`${f.rules} alert rule`);
    expect(a).toContain(`${f.brandFollows} brands and ${f.creatorFollows} creators to follow`);
    expect(a).toContain(`${f.instantPerMonth} instant alert a month`);
    expect(a).toContain(`${f.profileViewsPerMonth} full brand profiles a month`);
    expect(a).toContain(`${PUBLIC_DELAY_DAYS} days after the content was published`);
    expect(a).toContain(`$${PLANS.scout.monthly} a month`);
  });

  it("answers the trust question with checkable facts and no social proof", () => {
    const a = answer("Is PatronWire legit and safe?");
    expect(a).toContain("public source and links back to it");
    expect(a).toContain("We don't sell personal data");
    expect(a).toContain("Stripe");
    expect(a).toContain("cancel any time");
    expect(a).toContain(`refundable within ${REFUND_DAYS} days`);
    expect(a).toContain(CONTACT_EMAIL);
    for (const x of GENERAL_FAQ) {
      expect(`${x.q} ${x.a}`, x.q).not.toMatch(/\b(?:\d[\d,.]*\+?\s*(?:users|creators use|customers|members)|trusted by|rated|reviews?|testimonials?|award)/i);
    }
  });

  it("says what is different without naming anyone else", () => {
    const a = answer("How is PatronWire different?");
    expect(a).toMatch(/public evidence/);
    expect(a).toMatch(/one record per brand across sources/);
    expect(a).toMatch(/alerts/);
    expect(a).not.toMatch(/\b(?:unlike|better than|competitors?|alternative to|vs\.?)\b/i);
  });

  it("keeps refund wording in step with the policy", () => {
    expect(answer("Can I get a refund?")).toContain(`within ${REFUND_DAYS} days`);
  });

  it("becomes FAQPage structured data with every question", () => {
    const ld = faqLd(GENERAL_FAQ) as { "@type": string; mainEntity: { name: string; acceptedAnswer: { text: string } }[] };
    expect(ld["@type"]).toBe("FAQPage");
    expect(ld.mainEntity.map((e) => e.name)).toEqual(GENERAL_FAQ.map((x) => x.q));
    expect(ld.mainEntity[2].acceptedAnswer.text).toBe(answer("How much does PatronWire cost?"));
  });

  it("the home page teaser is four of the same questions", () => {
    expect(HOME_FAQ).toHaveLength(4);
    for (const x of HOME_FAQ) expect(GENERAL_FAQ).toContain(x);
    expect(HOME_FAQ[0].q).toBe("What is PatronWire?");
  });
});
