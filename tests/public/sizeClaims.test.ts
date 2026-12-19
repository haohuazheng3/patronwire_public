/**
 * Creator size is known only from a published audience count (YouTube subscriber counts once connected; chart ranks
 * are never turned into sizes); unknown-size creators never match size-based alerts. The copy must not promise more.
 */
import { describe, expect, it } from "vitest";
import { GENERAL_FAQ } from "@/content/faq";
import { NICHE_AND_SIZE, PUBLIC_EVENT_COPY, SIZE_SOURCES } from "@/content/size";
import { CATEGORY_SENTENCE } from "@/lib/seo/siteLd";
import { llmsFullTxt, llmsTxt } from "@/lib/public/llms";
import { PLANS, PLAN_ORDER } from "@/lib/plans";

const abs = (p: string) => `https://patronwire.com${p}`;
/** "your size" / "their size" is only allowed right after the public-signal qualifier. */
const unqualified = (t: string) => t.replace(/where public size signals exist, at (your|their) size/g, "").match(/\b(your|their) size\b|creators like you your size|under 100k”/gi);

describe("size claims", () => {
  it("the promise always carries the public-signal qualifier", () => {
    expect(NICHE_AND_SIZE).toContain("where public size signals exist");
    expect(CATEGORY_SENTENCE).toContain("where public size signals exist");
    expect(SIZE_SOURCES).toMatch(/published audience count/);
    expect(SIZE_SOURCES).toMatch(/don't turn chart ranks into guesses/);
    expect(SIZE_SOURCES).toMatch(/never matches a size-based alert/);
  });

  it("FAQ, llms.txt, plan highlights and the site sentence promise no unqualified size matching", () => {
    const texts = [
      CATEGORY_SENTENCE,
      ...GENERAL_FAQ.map((x) => `${x.q} ${x.a}`),
      llmsTxt(abs, null, null),
      llmsFullTxt(abs, null, null),
      ...PLAN_ORDER.flatMap((id) => [PLANS[id].tagline, ...PLANS[id].highlights]),
    ];
    for (const t of texts) expect(unqualified(t), t.slice(0, 80)).toBeNull();
  });

  it("the public event copy for small_creator says the size must be known", () => {
    expect(PUBLIC_EVENT_COPY.small_creator?.describe).toMatch(/known audience under 100k/);
    expect(PUBLIC_EVENT_COPY.small_creator?.name).not.toMatch(/your size/i);
  });
});
