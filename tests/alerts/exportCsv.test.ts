import { describe, expect, it } from "vitest";
import {
  CSV_BOM, EXPORT_COLUMNS, brandsCsv, csvCell, csvLine, exportFilename, exportMarkerKey, parseExportList, programUrls, rowsFromCards, rowsFromFollows,
} from "@/lib/alerts/exportCsv";
import type { BrandCard } from "@/lib/readmodel/types";

const SITE = "https://patronwire.com";

function card(over: Partial<BrandCard> = {}): BrandCard {
  return {
    slug: "acme", name: "Acme", domain: "acme.com", logoUrl: null, categories: ["ai-tools"], momentum: "active",
    sponsorships30d: 3, sponsorships90d: 7, sponsorshipsAll: 12, creators90d: 5, platforms: ["podcast", "newsletter"],
    smallCreatorFriendly: true, hasOpenProgram: true, firstSeenAt: "2026-10-02T08:00:00.000Z", lastSeenAt: "2026-12-18T09:30:00.000Z",
    ...over,
  } as BrandCard;
}

/** Splits one CSV record the way a spreadsheet does (quotes, doubled quotes, commas and line breaks inside quotes). */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\r" && text[i + 1] === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; i++; }
    else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

describe("csvCell", () => {
  it("leaves plain text alone and writes nothing for a missing value", () => {
    expect(csvCell("Acme")).toBe("Acme");
    expect(csvCell(null)).toBe("");
    expect(csvCell(undefined)).toBe("");
    expect(csvCell("")).toBe("");
  });

  it("quotes commas, quotes and line breaks, doubling the quotes", () => {
    expect(csvCell("Acme, Inc.")).toBe('"Acme, Inc."');
    expect(csvCell('The "best" VPN')).toBe('"The ""best"" VPN"');
    expect(csvCell("line one\nline two")).toBe('"line one\nline two"');
    expect(csvCell("a\r\nb")).toBe('"a\r\nb"');
  });

  it.each([
    ["=HYPERLINK(\"https://evil.example\",\"x\")", "'=HYPERLINK"],
    ["+1+1", "'+1+1"],
    ["-2+3", "'-2+3"],
    ["@SUM(A1:A9)", "'@SUM(A1:A9)"],
    ["\t=1+1", "'\t=1+1"],
    ["\r=1+1", "'\r=1+1"],
  ])("neutralises a cell a spreadsheet would run as a formula: %j", (value, start) => {
    const out = csvCell(value);
    // Unquoted, the cell text starts with the apostrophe.
    const text = out.startsWith('"') ? out.slice(1, -1).replace(/""/g, '"') : out;
    expect(text.startsWith(start)).toBe(true);
    expect(text).toBe(`'${value}`);
  });

  it("only looks at the first character", () => {
    expect(csvCell("Acme = fun")).toBe("Acme = fun");
    expect(csvCell("a-b")).toBe("a-b");
    expect(csvCell("me@example.com")).toBe("me@example.com");
  });

  it("writes our own numbers as numbers, also a negative one", () => {
    expect(csvCell(12)).toBe("12");
    expect(csvCell(0)).toBe("0");
    expect(csvCell(-5)).toBe("-5");
    expect(csvCell(Number.NaN)).toBe("");
    expect(csvCell(Number.POSITIVE_INFINITY)).toBe("");
  });

  it("joins a line with commas", () => {
    expect(csvLine(["a", 1, null, "b,c"])).toBe('a,1,,"b,c"');
  });
});

describe("brandsCsv", () => {
  const ctx = { site: SITE, youtubeInSnapshots: false };

  it("starts with a BOM, ends every record with CRLF, and has exactly the whitelisted columns", () => {
    const csv = brandsCsv(rowsFromCards([card()], new Map([["acme", "https://acme.com/creators"]])), ctx);
    expect(csv.startsWith(CSV_BOM)).toBe(true);
    expect(csv.endsWith("\r\n")).toBe(true);
    const rows = parseCsv(csv.slice(1));
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual([
      "Brand", "Website", "Niches", "Platforms", "Disclosed sponsorships (30 days)", "Disclosed sponsorships (90 days)",
      "Disclosed sponsorships (all time)", "Creators sponsored (90 days)", "First seen", "Last sponsorship seen", "Momentum",
      "Open creator program", "Program page", "PatronWire page",
    ]);
    expect(rows[0]).toEqual(EXPORT_COLUMNS.map((c) => c.header));
    expect(rows[1]).toEqual([
      "Acme", "acme.com", "AI tools", "Podcasts; Newsletters", "3", "7", "12", "5", "2026-10-02", "2026-12-18", "Active", "Yes",
      "https://acme.com/creators", "https://patronwire.com/brands/acme",
    ]);
  });

  it("carries nothing a card holds beyond the named fields", () => {
    const loaded = { ...card(), logoUrl: "https://cdn.example/logo.png", contactEmail: "partnerships@acme.com", youtubeChannelId: "UC123", subscriberCount: 912_000, evidence: "secret snippet" } as unknown as BrandCard;
    const csv = brandsCsv(rowsFromCards([loaded], new Map()), ctx);
    for (const leak of ["logo.png", "partnerships@", "UC123", "912000", "secret snippet"]) expect(csv).not.toContain(leak);
    expect(parseCsv(csv.slice(1))[1]).toHaveLength(EXPORT_COLUMNS.length);
  });

  it("with YouTube-sourced rows in the public snapshots: no counts, dates or momentum, and no YouTube among the platforms", () => {
    const csv = brandsCsv(rowsFromCards([card({ platforms: ["youtube", "podcast"] as BrandCard["platforms"] })], new Map()), { site: SITE, youtubeInSnapshots: true });
    const [header, row] = parseCsv(csv.slice(1));
    const cell = (name: string) => row[header.indexOf(name)];
    expect(cell("Brand")).toBe("Acme");
    expect(cell("Platforms")).toBe("Podcasts");
    for (const name of ["Disclosed sponsorships (30 days)", "Disclosed sponsorships (90 days)", "Disclosed sponsorships (all time)", "Creators sponsored (90 days)", "First seen", "Last sponsorship seen", "Momentum"]) {
      expect(cell(name)).toBe("");
    }
    expect(csv).not.toContain("YouTube");
  });

  it("never lists YouTube as a platform, whatever the flag", () => {
    const csv = brandsCsv(rowsFromCards([card({ platforms: ["youtube"] as BrandCard["platforms"] })], new Map()), ctx);
    expect(csv).not.toContain("YouTube");
  });

  it("neutralises a hostile brand name in place", () => {
    const csv = brandsCsv(rowsFromCards([card({ name: '=cmd|"/c calc"!A1', slug: "evil" })], new Map()), ctx);
    const row = parseCsv(csv.slice(1))[1];
    expect(row[0]).toBe(`'=cmd|"/c calc"!A1`);
  });

  it("a followed brand with no public card is its name and website, nothing invented", () => {
    const rows = rowsFromFollows([{ slug: "newco", name: "NewCo", domain: "newco.io" }, { slug: "acme", name: "Acme (old name)", domain: "acme.com" }], [card()], new Map([["acme", "https://acme.com/creators"], ["newco", "https://newco.io/x"]]));
    const parsed = parseCsv(brandsCsv(rows, ctx).slice(1));
    expect(parsed[1]).toEqual(["NewCo", "newco.io", "", "", "", "", "", "", "", "", "", "", "", ""]);
    // The card's own name wins over the follow's copy, and the order is the order followed.
    expect(parsed[2][0]).toBe("Acme");
    expect(parsed[2][12]).toBe("https://acme.com/creators");
  });
});

describe("programUrls", () => {
  it("keeps the first open program per brand and only http(s) links", () => {
    const urls = programUrls([
      { brand: { slug: "acme" }, url: "https://acme.com/closed", status: "closed" },
      { brand: { slug: "acme" }, url: "https://acme.com/creators", status: "open" },
      { brand: { slug: "acme" }, url: "https://acme.com/second", status: "open" },
      { brand: { slug: "odd" }, url: "javascript:alert(1)", status: "open" },
    ] as Parameters<typeof programUrls>[0]);
    expect([...urls]).toEqual([["acme", "https://acme.com/creators"]]);
  });
});

describe("what a request asks for", () => {
  const q = (s: string) => parseExportList(new URLSearchParams(s));

  it("accepts the two lists and nothing else", () => {
    expect(q("list=following")).toEqual({ list: "following" });
    expect(q("list=category&category=ai-tools")).toEqual({ list: "category", category: "ai-tools" });
    expect(q("")).toBeNull();
    expect(q("list=everything")).toBeNull();
    expect(q("list=category")).toBeNull();
    expect(q("list=category&category=not-a-niche")).toBeNull();
    expect(q("list=category&category=__proto__")).toBeNull();
    expect(q("list=category&category=../../etc")).toBeNull();
  });

  it("names the file after the list and the day, and keys a repeat by member, list and UTC day", () => {
    const at = new Date("2026-12-20T23:59:00.000Z");
    expect(exportFilename({ list: "following" }, at)).toBe("patronwire-following-2026-12-20.csv");
    expect(exportFilename({ list: "category", category: "ai-tools" }, at)).toBe("patronwire-ai-tools-2026-12-20.csv");
    expect(exportMarkerKey("user_a", { list: "following" }, at)).toBe("exp:user_a:following:2026-12-20");
    expect(exportMarkerKey("user_a", { list: "category", category: "ai-tools" }, at)).toBe("exp:user_a:category:ai-tools:2026-12-20");
    expect(exportMarkerKey("user_a", { list: "following" }, new Date("2026-12-21T00:00:00.000Z"))).not.toBe(exportMarkerKey("user_a", { list: "following" }, at));
  });
});
