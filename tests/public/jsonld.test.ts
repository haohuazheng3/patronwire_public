import { describe, expect, it } from "vitest";
import { articleLd, breadcrumbLd, brandPageLd, datasetLd, faqLd, itemListLd, ldJson } from "@/lib/seo/jsonld";

describe("ldJson", () => {
  it("cannot break out of a script tag", () => {
    const out = ldJson({ name: "</script><script>alert(1)</script> & co \u2028" });
    expect(out).not.toContain("</script>");
    expect(out).not.toContain("<");
    expect(out).not.toContain("&");
    expect(out).not.toContain("\u2028");
    expect(JSON.parse(out)).toEqual({ name: "</script><script>alert(1)</script> & co \u2028" });
  });
});

describe("builders", () => {
  it("prepends Home to breadcrumbs", () => {
    const ld = breadcrumbLd([{ name: "Brands", path: "/brands" }]) as { itemListElement: { position: number; name: string; item: string }[] };
    expect(ld.itemListElement.map((i) => i.name)).toEqual(["Home", "Brands"]);
    expect(ld.itemListElement[1]).toMatchObject({ position: 2, item: "https://patronwire.com/brands" });
  });

  it("returns null for an empty FAQ", () => {
    expect(faqLd([])).toBeNull();
    expect(faqLd([{ q: " ", a: "x" }])).toBeNull();
    const ld = faqLd([{ q: "Q?", a: "A." }]) as { mainEntity: unknown[] };
    expect(ld.mainEntity).toHaveLength(1);
  });

  it("returns null for an empty item list", () => {
    expect(itemListLd("x", [], "/x")).toBeNull();
    expect(itemListLd("x", [{ name: "A", path: "/a" }], "/x")).toMatchObject({ "@type": "ItemList", numberOfItems: 1 });
  });

  it("describes a brand page about an organization, published by PatronWire", () => {
    const ld = brandPageLd({ slug: "acme", name: "Acme", domain: "acme.example", website: "https://acme.example", logoUrl: null, description: null }, "Acme sponsorships", "desc") as Record<string, Record<string, unknown>>;
    expect(ld["@type"]).toBe("WebPage");
    expect(ld.about["@type"]).toBe("Organization");
    expect(ld.about.name).toBe("Acme");
    expect(JSON.stringify(ld)).toContain("https://patronwire.com/#org");
  });

  it("credits articles to the organization, never a person", () => {
    const ld = articleLd({ title: "T", description: "D", path: "/blog/a/b", publishedAt: "2026-12-01" }) as Record<string, Record<string, unknown>>;
    expect(ld.author["@id"]).toBe("https://patronwire.com/#org");
    expect(ld.publisher["@id"]).toBe("https://patronwire.com/#org");
  });

  it("builds a dataset", () => {
    expect(datasetLd({ name: "N", description: "D", path: "/stats", dateModified: "2026-12-19" })).toMatchObject({ "@type": "Dataset", url: "https://patronwire.com/stats", dateModified: "2026-12-19" });
  });
});
