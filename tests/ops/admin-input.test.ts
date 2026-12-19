import { describe, expect, it } from "vitest";
import { nameFromDomain, ownPageTarget, slugify } from "@/lib/admin/text";
import { CandidateActionSchema, MessageActionSchema, SourceUpdateSchema, UserActionSchema } from "@/lib/admin/schemas";
import { readInput, safeBack } from "@/lib/admin/http";
import { signAdminToken, verifyAdminToken, adminTokenFrom, ADMIN_TTL_SEC } from "@/lib/admin/session";

describe("text helpers", () => {
  it("slugify", () => {
    expect(slugify("Notion Labs")).toBe("notion-labs");
    expect(slugify("  Café & Crème!! ")).toBe("cafe-and-creme");
    expect(slugify("---")).toBe("");
    expect(slugify("a".repeat(100))).toHaveLength(80);
  });

  it("nameFromDomain", () => {
    expect(nameFromDomain("notion.so")).toBe("Notion");
    expect(nameFromDomain("get-ground.co.uk")).toBe("Get Ground");
  });

  it("ownPageTarget recognises only our creator and brand pages", () => {
    expect(ownPageTarget("https://patronwire.com/creators/the-daily-show")).toEqual({ type: "creator", slug: "the-daily-show" });
    expect(ownPageTarget("https://www.patronwire.com/brands/notion/")).toEqual({ type: "brand", slug: "notion" });
    expect(ownPageTarget("https://patronwire.com/brands/notion/programs")).toBeNull();
    expect(ownPageTarget("https://example.com/creators/x")).toBeNull();
    expect(ownPageTarget("not a url")).toBeNull();
  });
});

describe("admin schemas", () => {
  it("promote: domain normalised, categories from form repeats or JSON arrays, max 5 known slugs", () => {
    const ok = CandidateActionSchema.parse({ action: "promote", domain: " Notion.SO ", name: "Notion", slug: "notion", categories: "ai-tools" });
    expect(ok).toMatchObject({ domain: "notion.so", categories: ["ai-tools"] });
    expect(CandidateActionSchema.safeParse({ action: "promote", domain: "notion.so", name: "Notion", slug: "Not ion", categories: [] }).success).toBe(false);
    expect(CandidateActionSchema.safeParse({ action: "promote", domain: "notion.so", name: "Notion", slug: "notion", categories: ["made-up"] }).success).toBe(false);
    expect(CandidateActionSchema.safeParse({ action: "reject", domain: "http://x" }).success).toBe(false);
  });

  it("source update coerces form booleans and needs a change", () => {
    expect(SourceUpdateSchema.parse({ key: "podcast_rss", enabled: "off" })).toMatchObject({ enabled: false });
    expect(SourceUpdateSchema.safeParse({ key: "podcast_rss" }).success).toBe(false);
    expect(SourceUpdateSchema.safeParse({ key: "Podcast RSS", enabled: true }).success).toBe(false);
  });

  it("comp days are bounded", () => {
    expect(UserActionSchema.parse({ action: "comp", userId: "user_1", days: "30" })).toMatchObject({ days: 30 });
    expect(UserActionSchema.safeParse({ action: "comp", userId: "user_1", days: 0 }).success).toBe(false);
    expect(UserActionSchema.safeParse({ action: "comp", userId: "user_1", days: 400 }).success).toBe(false);
  });

  it("hide_target only exists for opt-outs", () => {
    expect(MessageActionSchema.safeParse({ action: "hide_target", kind: "opt_out", id: 3 }).success).toBe(true);
    expect(MessageActionSchema.safeParse({ action: "hide_target", kind: "contact", id: 3 }).success).toBe(false);
  });
});

describe("request helpers", () => {
  it("safeBack never redirects off-site", () => {
    const base = "https://patronwire.com/api/admin/errors";
    expect(safeBack("/admin/errors?all=1", base)).toBe("/admin/errors?all=1");
    expect(safeBack("https://patronwire.com/admin", base)).toBe("/admin");
    expect(safeBack("https://evil.example/admin", base)).toBeNull();
    expect(safeBack("//evil.example/x", base)).toBeNull();
    expect(safeBack(null, base)).toBeNull();
  });

  it("readInput reads JSON and form posts (repeated fields become arrays)", async () => {
    const j = await readInput(new Request("https://patronwire.com/api/x", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ a: 1 }) }));
    expect(j).toEqual({ data: { a: 1 }, form: false, back: null });

    const f = await readInput(
      new Request("https://patronwire.com/api/x", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", referer: "https://patronwire.com/admin/review" },
        body: "categories=ai-tools&categories=finance&name=Notion",
      }),
    );
    expect(f?.form).toBe(true);
    expect(f?.data).toEqual({ categories: ["ai-tools", "finance"], name: "Notion" });
    expect(f?.back).toBe("/admin/review");

    expect(await readInput(new Request("https://patronwire.com/api/x", { method: "POST", body: "[1,2]" }))).toBeNull();
    expect(await readInput(new Request("https://patronwire.com/api/x", { method: "POST", body: "x".repeat(100) }), 50)).toBeNull();
  });
});

describe("admin session token", () => {
  const SECRET = "session-secret-for-tests";
  it("verifies its own tokens until they expire", async () => {
    const now = Date.parse("2026-12-19T00:00:00Z");
    const t = await signAdminToken(SECRET, now);
    expect(await verifyAdminToken(t, SECRET, now)).toBe(true);
    expect(await verifyAdminToken(t, SECRET, now + (ADMIN_TTL_SEC + 1) * 1000)).toBe(false);
    expect(await verifyAdminToken(t, "other-secret", now)).toBe(false);
    const [exp, sig] = t.split(".");
    expect(await verifyAdminToken(`${Number(exp) + 1000}.${sig}`, SECRET, now)).toBe(false);
    expect(await verifyAdminToken(t, "", now)).toBe(false);
    expect(await verifyAdminToken(null, SECRET, now)).toBe(false);
  });

  it("reads the cookie off a request", () => {
    const req = new Request("https://patronwire.com/admin", { headers: { cookie: "a=1; pw_admin=123.abc; b=2" } });
    expect(adminTokenFrom(req)).toBe("123.abc");
  });
});
