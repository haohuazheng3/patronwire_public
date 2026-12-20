/**
 * One description of the product, everywhere. The long sentence and its short form live in content/brand.ts; every
 * surface that says what PatronWire is quotes one of them word for word instead of writing its own variant.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { BRAND_ONE_LINER, BRAND_SHORT } from "@/content/brand";
import { GENERAL_FAQ } from "@/content/faq";
import { CONTACT_EMAIL, CONTACT_REPLY_PROMISE, OPERATOR } from "@/content/site";
import { llmsFullTxt, llmsTxt } from "@/lib/public/llms";
import { CATEGORY_SENTENCE, siteLd } from "@/lib/seo/siteLd";

const src = (path: string) => readFileSync(fileURLToPath(new URL(`../../src/${path}`, import.meta.url)), "utf8");
const abs = (p: string) => `https://patronwire.com${p}`;
const node = (type: string) => siteLd["@graph"].find((n) => n["@type"] === type) as { description?: string } | undefined;

describe("the brand sentence", () => {
  it("is the agreed definition, with the size claim qualified", () => {
    expect(BRAND_ONE_LINER.startsWith("PatronWire is a sponsorship intelligence service for independent creators: ")).toBe(true);
    expect(BRAND_ONE_LINER).toContain("where public size signals exist, at their size");
    expect(BRAND_SHORT.startsWith("PatronWire is a sponsorship intelligence service for independent creators: ")).toBe(true);
    // The short form makes no size claim at all, so it needs no qualifier.
    expect(BRAND_SHORT).not.toMatch(/\bsize\b/);
  });

  it("is what structured data says: the long form for the organization, the short one for the site", () => {
    expect(node("Organization")?.description).toBe(BRAND_ONE_LINER);
    expect(node("WebSite")?.description).toBe(BRAND_SHORT);
    expect(CATEGORY_SENTENCE).toBe(BRAND_ONE_LINER);
  });

  it("opens llms.txt, llms-full.txt and the first FAQ answer", () => {
    expect(llmsTxt(abs, null, null)).toContain(`> ${BRAND_ONE_LINER}`);
    expect(llmsFullTxt(abs, null, null)).toContain(`> ${BRAND_ONE_LINER}`);
    const what = GENERAL_FAQ.find((x) => x.q === "What is PatronWire?");
    expect(what?.a.startsWith(BRAND_ONE_LINER)).toBe(true);
  });

  it("is quoted, not rewritten, by the home page, About, the footer and the default meta description", () => {
    const home = src("app/page.tsx");
    expect(home).toContain("<p className=\"lede mt-6 max-w-xl\">{BRAND_ONE_LINER}</p>");
    expect(home).toContain("description: BRAND_SHORT,");
    const about = src("app/about/page.tsx");
    expect(about).toContain("<p>{BRAND_ONE_LINER}</p>");
    expect(about).toContain("[\"What it is\", BRAND_SHORT]");
    expect(src("components/site/Footer.tsx")).toContain("{BRAND_SHORT}</p>");
    expect(src("app/layout.tsx")).toContain("description: BRAND_SHORT,");
  });

  it("no page in the public tree writes another “sponsorship intelligence … for independent creators:” sentence by hand", () => {
    const files = ["app/page.tsx", "app/about/page.tsx", "app/how-it-works/page.tsx", "app/faq/page.tsx", "app/layout.tsx", "components/site/Footer.tsx", "content/faq.ts", "lib/public/llms.ts", "lib/seo/siteLd.ts"];
    for (const f of files) {
      const hand = src(f).match(/["'`>][^"'`<>\n]*[Ss]ponsorship intelligence[^"'`<>\n]*for independent creators:[^"'`<>\n]*/g) ?? [];
      expect(hand, f).toEqual([]);
    }
  });
});

describe("who runs it and how to reach them", () => {
  it("About names the operator without inventing a company or a person", () => {
    expect(OPERATOR).toBe("PatronWire, an independent product.");
    const about = src("app/about/page.tsx");
    expect(about).toContain("[\"Operated by\", <>{OPERATOR} Contact: <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a></>]");
  });

  it("the contact page shows the reply promise next to the form whether or not a message was sent", () => {
    expect(CONTACT_REPLY_PROMISE).toBe(`We reply from ${CONTACT_EMAIL}, usually within two working days.`);
    const page = src("app/contact/page.tsx");
    const form = page.indexOf("<ContactForm");
    const promise = page.indexOf("{CONTACT_REPLY_PROMISE}</p>");
    expect(promise).toBeGreaterThan(-1);
    expect(promise).toBeLessThan(form);
    // The address is on the page as text and as a mailto link.
    expect(page).toContain("<a href={`mailto:${CONTACT_EMAIL}`}");
    expect(page).toMatch(/<Icon name="mail" size=\{18\} \/> \{CONTACT_EMAIL\}/);
  });
});
