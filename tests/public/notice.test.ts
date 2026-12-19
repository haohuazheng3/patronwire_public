import { describe, expect, it } from "vitest";
import { buildNotice, EXAMPLE_NOTICE } from "@/lib/public/notice";
import { brand, row } from "./fixtures";

describe("buildNotice", () => {
  it("prefers a real sponsorship of a small creator", () => {
    const big = row({ creator: { slug: "big", title: "Big Show", platform: "podcast", audienceBand: "macro", imageUrl: null } });
    const small = row({ brand: { slug: "b", name: "Small Sponsor", domain: "s.example" }, creator: { slug: "s", title: "Small Show", platform: "newsletter", audienceBand: "nano", imageUrl: null } });
    const n = buildNotice([big, small], []);
    expect(n.example).toBe(false);
    expect(n.title).toBe("Small Sponsor sponsored Small Show");
  });

  it("falls back to a new brand, then to the labelled example", () => {
    expect(buildNotice([], [brand({ name: "Fresh Co" })]).title).toBe("New sponsor: Fresh Co");
    expect(buildNotice([], [])).toEqual(EXAMPLE_NOTICE);
    expect(EXAMPLE_NOTICE.example).toBe(true);
  });
});
