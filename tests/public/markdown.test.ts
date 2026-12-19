import { describe, expect, it } from "vitest";
import { inlineText, parseFrontmatter, parseInline, parseMarkdown, safeLink, slugify, toc, wordCount } from "@/lib/public/markdown";

describe("frontmatter", () => {
  it("splits data and body", () => {
    const { data, body } = parseFrontmatter("---\ntitle: Hello: world\ncategory: brand-reports\n---\n\nBody text");
    expect(data).toEqual({ title: "Hello: world", category: "brand-reports" });
    expect(body.trim()).toBe("Body text");
  });

  it("treats a file without frontmatter as body", () => {
    expect(parseFrontmatter("Just text").data).toEqual({});
  });
});

describe("links", () => {
  it("allows only safe destinations", () => {
    expect(safeLink("https://example.com")).toBe("https://example.com/");
    expect(safeLink("/brands")).toBe("/brands");
    expect(safeLink("#faq")).toBe("#faq");
    expect(safeLink("mailto:contact@patronwire.com")).toBe("mailto:contact@patronwire.com");
    expect(safeLink("javascript:alert(1)")).toBeNull();
    expect(safeLink("//evil.example")).toBeNull();
    expect(safeLink("data:text/html;base64,xx")).toBeNull();
  });

  it("drops unsafe links but keeps their text", () => {
    const inl = parseInline("see [this](javascript:alert(1)) now");
    expect(inl.some((x) => x.t === "link")).toBe(false);
    expect(inlineText(inl)).toContain("this");
  });
});

describe("inline", () => {
  it("parses bold, italic, code and links", () => {
    const inl = parseInline("**bold** and *em* and `code` and [link](/brands)");
    const types = inl.map((x) => x.t);
    expect(types).toContain("strong");
    expect(types).toContain("em");
    expect(types).toContain("code");
    expect(types).toContain("link");
    expect(inlineText(inl)).toBe("bold and em and code and link");
  });

  it("never passes HTML through", () => {
    const inl = parseInline("<script>alert(1)</script>");
    expect(inl).toEqual([{ t: "text", v: "<script>alert(1)</script>" }]);
  });
});

describe("blocks", () => {
  const md = [
    "# Title becomes h2",
    "",
    "Intro paragraph with **bold**.",
    "",
    "## Section",
    "",
    "- one",
    "- two",
    "",
    "1. first",
    "2. second",
    "",
    "> a quote",
    "",
    "```ts",
    "const x = 1;",
    "```",
    "",
    "| A | B |",
    "|---|---|",
    "| 1 | 2 |",
    "",
    "---",
    "",
    '![Alt text](https://example.com/a.png "Caption")',
    "",
    "## Section",
  ].join("\n");
  const blocks = parseMarkdown(md);

  it("produces the expected block types", () => {
    expect(blocks.map((b) => b.t)).toEqual(["h", "p", "h", "ul", "ol", "quote", "code", "table", "hr", "img", "h"]);
  });

  it("never renders an h1 and gives headings unique ids", () => {
    const hs = blocks.filter((b) => b.t === "h");
    expect(hs.every((h) => h.t === "h" && h.level >= 2)).toBe(true);
    const ids = hs.map((h) => (h.t === "h" ? h.id : ""));
    expect(new Set(ids).size).toBe(ids.length);
    expect(toc(blocks).map((h) => h.text)).toEqual(["Title becomes h2", "Section", "Section"]);
  });

  it("keeps code verbatim and counts words", () => {
    const code = blocks.find((b) => b.t === "code");
    expect(code && code.t === "code" ? code.v : "").toBe("const x = 1;");
    expect(wordCount(blocks)).toBeGreaterThan(5);
  });

  it("rejects unsafe image sources", () => {
    expect(parseMarkdown("![x](javascript:alert(1))").some((b) => b.t === "img")).toBe(false);
  });

  it("slugifies headings", () => {
    expect(slugify("How to pitch: a 5-step guide!")).toBe("how-to-pitch-a-5-step-guide");
  });
});
