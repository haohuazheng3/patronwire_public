/** The seed files must stay valid: verified, sourced, consistent, and never fabricated. */
import { describe, expect, it } from "vitest";
import { assignSlugs, loadSeeds, planAliases, validateSeeds, type SeedBrand } from "@/lib/intel/seeds";
import brandsJson from "../../data/seeds/brands.json";

const seeds = loadSeeds();
/** The public repository ships a small sample as data/seeds (see .public-allowlist); size checks are for the real files. */
const isSample = (brandsJson as { sample?: boolean }).sample === true;

describe("seed files", () => {
  it("validate cleanly", () => {
    expect(validateSeeds(seeds)).toEqual([]);
  });

  it("meet the minimum sizes", () => {
    if (!isSample) {
      expect(seeds.brands.length).toBeGreaterThanOrEqual(150);
      expect(seeds.programs.length).toBeGreaterThanOrEqual(60);
      expect(seeds.newsletters.length).toBeGreaterThanOrEqual(40);
    }
    expect(seeds.sources.map((s) => s.key).sort()).toEqual(["ats", "content_rewards", "curated", "dub", "newsletter_rss", "podcast_rss", "program_page", "user_report", "youtube_api"]);
  });

  it("keep YouTube on a 30-day retention and Dub off while its terms are unclear", () => {
    expect(seeds.sources.find((s) => s.key === "youtube_api")?.retentionDays).toBe(30);
    const dub = seeds.sources.find((s) => s.key === "dub")!;
    expect(dub.tosStatus).toBe("ambiguous");
    expect(dub.enabled).toBe(false);
  });

  it("programs carry a source for every stated term", () => {
    for (const p of seeds.programs) {
      for (const [field, src] of Object.entries(p.fieldSources)) {
        expect(src.url, `${p.slug}.${field}`).toBe(p.url);
        expect(src.at).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      }
    }
  });

  it("no seed points at sources we never fetch", () => {
    for (const p of seeds.programs) expect(p.url).not.toMatch(/partnerstack\.com|impact\.com|linkedin\.com/);
    for (const f of [...seeds.newsletters, ...seeds.podcasts]) expect(f.feedUrl).not.toMatch(/youtube\.com|linkedin\.com/);
  });

  it("validation catches broken seeds", () => {
    const broken = structuredClone(seeds);
    broken.programs[0].brandDomain = "not-in-seed.example";
    broken.programs[1].commissionPct = 30;
    broken.programs[1].fieldSources = {};
    broken.brands[0].categories = ["made-up"];
    const errs = validateSeeds(broken);
    expect(errs.some((e) => e.includes("not in brands.json"))).toBe(true);
    expect(errs.some((e) => e.includes("commissionPct has no fieldSource"))).toBe(true);
    expect(errs.some((e) => e.includes("unknown category made-up"))).toBe(true);
  });
});

describe("seed planning", () => {
  const b = (domain: string, name: string, aliases: SeedBrand["aliases"] = []): SeedBrand => ({
    name,
    domain,
    website: null,
    categories: ["other"],
    aliases,
    parent: null,
    verified: { at: "2026-12-19", url: `https://${domain}/`, status: 200, finalUrl: `https://${domain}/` },
  });

  it("drops a name two brands share; keeps everything else normalised", () => {
    const plan = planAliases([b("runway.com", "Runway", [{ kind: "domain", value: "RunwayML.com" }]), b("runway.team", "Runway"), b("workos.com", "WorkOS")]);
    expect(plan.find((a) => a.kind === "name" && a.value === "runway")).toBeUndefined();
    expect(plan).toContainEqual({ domain: "runway.com", kind: "domain", value: "runwayml.com", ambiguous: false });
    expect(plan).toContainEqual({ domain: "workos.com", kind: "name", value: "workos", ambiguous: false });
  });

  it("marks common-word names ambiguous", () => {
    const plan = planAliases([b("notion.com", "Notion")]);
    expect(plan).toContainEqual({ domain: "notion.com", kind: "name", value: "notion", ambiguous: true });
  });

  it("assigns unique slugs against taken ones", () => {
    const slugs = assignSlugs(
      [
        { key: "a", name: "Kit", domain: "kit.com" },
        { key: "b", name: "Kit", domain: "kit.co" },
        { key: "c", name: "Kit", domain: "kit.com" },
      ],
      new Set(["kit"]),
    );
    expect(slugs.get("a")).toBe("kit-com");
    expect(slugs.get("b")).toBe("kit-co");
    expect(slugs.get("c")).toBe("kit-2");
  });
});
