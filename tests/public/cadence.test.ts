/**
 * How often each source is read, as the pages state it, against the schedule the ingest actually runs
 * (lib/intel/run.ts): only feeds and per-view campaign listings are in the hourly cycle; program pages are checked in
 * the daily cycle and job boards in the weekly one. No page may say that everything is read every hour.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { GENERAL_FAQ } from "@/content/faq";
import { SOURCE_CADENCE, SOURCE_SUMMARY } from "@/content/site";
import { llmsFullTxt, llmsTxt } from "@/lib/public/llms";

const src = (path: string) => readFileSync(fileURLToPath(new URL(`../../src/${path}`, import.meta.url)), "utf8");
const abs = (p: string) => `https://patronwire.com${p}`;
const source = (name: string) => SOURCE_SUMMARY.find((s) => s.name === name)!;

/** The stage names of one cycle, read from the ingest's own table. */
function stages(cycle: "hourly" | "daily" | "weekly"): string[] {
  const run = src("lib/intel/run.ts");
  const block = new RegExp(`\\n  ${cycle}: \\[([\\s\\S]*?)\\n  \\],`).exec(run)?.[1] ?? "";
  return [...block.matchAll(/name: "([a-z_]+)"/g)].map((m) => m[1]);
}

describe("the schedule the copy describes is the one the ingest runs", () => {
  it("hourly: feeds and per-view campaigns; daily: program pages; weekly: job boards", () => {
    expect(stages("hourly")).toEqual(expect.arrayContaining(["podcasts", "newsletters", "content_rewards"]));
    expect(stages("hourly")).not.toContain("programs");
    expect(stages("hourly")).not.toContain("ats");
    expect(stages("daily")).toEqual(expect.arrayContaining(["programs", "dub"]));
    expect(stages("weekly")).toEqual(expect.arrayContaining(["ats", "program_discovery"]));
  });

  it("the cron entries are one hourly, one daily and one weekly cycle", () => {
    const vercel = JSON.parse(readFileSync(fileURLToPath(new URL("../../vercel.json", import.meta.url)), "utf8")) as { crons: { path: string; schedule: string }[] };
    const at = (path: string) => vercel.crons.find((c) => c.path === path)?.schedule;
    expect(at("/api/cron/hourly")).toBe("7 * * * *");
    expect(at("/api/cron/daily")).toBe("7 6 * * *");
    expect(at("/api/cron/weekly")).toBe("7 6 * * 1");
  });
});

describe("source cadence copy", () => {
  it("the one-sentence summary names all three rhythms", () => {
    expect(SOURCE_CADENCE).toMatch(/feeds and pay-per-view campaign listings are read in hourly runs/);
    expect(SOURCE_CADENCE).toMatch(/program pages in a daily run/);
    expect(SOURCE_CADENCE).toMatch(/hiring signals in a weekly run/);
  });

  it("every source states its own schedule, and only the hourly ones mention an hour", () => {
    for (const s of SOURCE_SUMMARY) expect(s.cadence.length, s.name).toBeGreaterThan(20);
    expect(source("Podcast RSS feeds").cadence).toMatch(/every hour/);
    expect(source("Podcast RSS feeds").cadence).toMatch(/every 2 to 6 hours for daily shows/);
    expect(source("Brand creator-program pages").cadence).toMatch(/daily run/);
    expect(source("Brand creator-program pages").cadence).not.toMatch(/hour/i);
    expect(source("Public job boards").cadence).toMatch(/weekly run/);
    expect(source("Public job boards").cadence).not.toMatch(/hour|daily/i);
    expect(source("Pay-per-view campaign listings").cadence).toMatch(/hourly run.*daily run/);
  });

  it("is repeated by the FAQ, llms.txt and the full text", () => {
    const faq = GENERAL_FAQ.find((x) => x.q === "How often is the data updated?");
    expect(faq?.a).toContain(SOURCE_CADENCE);
    expect(llmsTxt(abs, null, null)).toContain(SOURCE_CADENCE);
    const full = llmsFullTxt(abs, null, null);
    expect(full).toContain(SOURCE_CADENCE);
    for (const s of SOURCE_SUMMARY) expect(full).toContain(s.cadence);
  });

  it("is shown on the pages that explain the product", () => {
    for (const page of ["app/about/page.tsx", "app/how-it-works/page.tsx", "app/methodology/page.tsx"]) expect(src(page), page).toContain("{SOURCE_CADENCE}");
    expect(src("app/how-it-works/page.tsx")).toContain("${SOURCE_CADENCE}");
    expect(src("app/methodology/page.tsx")).toContain("{s.cadence}");
  });

  it("no public page says every source is read every hour", () => {
    const gone = [
      "reads those places every hour",
      "We read the public record, every hour",
      "Every hour: podcast show notes",
      "brand program pages every hour",
    ];
    const pages = ["app/page.tsx", "app/about/page.tsx", "app/how-it-works/page.tsx", "app/methodology/page.tsx", "app/faq/page.tsx", "content/faq.ts", "content/site.ts", "lib/public/llms.ts", "lib/seo/siteLd.ts"];
    for (const page of pages) for (const phrase of gone) expect(src(page).includes(phrase), `${page}: “${phrase}”`).toBe(false);
  });
});
