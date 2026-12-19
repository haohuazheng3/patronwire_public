import { describe, expect, it, vi } from "vitest";
import { parsePost } from "@/lib/public/blog";

const good = `---
title: How to find podcast sponsors
description: A short guide.
category: sponsorship-playbooks
publishedAt: 2026-12-01
updatedAt: 2026-12-10
image: https://example.com/a.png
imageAlt: An example
---

## Start here

Some words for the reading time.`;

describe("parsePost", () => {
  it("parses a valid post", () => {
    const p = parsePost("find-podcast-sponsors", good);
    expect(p).not.toBeNull();
    expect(p).toMatchObject({
      slug: "find-podcast-sponsors",
      category: "sponsorship-playbooks",
      path: "/blog/sponsorship-playbooks/find-podcast-sponsors",
      publishedAt: "2026-12-01",
      updatedAt: "2026-12-10",
      image: "https://example.com/a.png",
      readingMinutes: 1,
    });
  });

  it("skips invalid or draft posts", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(parsePost("x", good.replace("category: sponsorship-playbooks", "category: nope"))).toBeNull();
    expect(parsePost("x", good.replace("publishedAt: 2026-12-01", "publishedAt: Dec 1"))).toBeNull();
    expect(parsePost("Bad Slug", good)).toBeNull();
    expect(parsePost("x", good.replace("---\n\n##", "draft: true\n---\n\n##"))).toBeNull();
    warn.mockRestore();
  });

  it("drops non-https images", () => {
    expect(parsePost("x", good.replace("https://example.com/a.png", "http://example.com/a.png"))?.image).toBeNull();
  });
});
