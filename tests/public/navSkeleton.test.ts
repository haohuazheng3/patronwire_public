import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { classifyNav, findResultsRegion, skeletonShape } from "@/components/ui/navState";

describe("classifyNav", () => {
  const here = "https://patronwire.com/brands?category=ai-tools";

  it("calls another path a page navigation", () => {
    expect(classifyNav(here, "/programs")).toBe("path");
    expect(classifyNav(here, "https://patronwire.com/brands/acme")).toBe("path");
    expect(classifyNav("https://patronwire.com/", "/pricing?plan=pro")).toBe("path");
  });

  it("calls other search params on the same path a result-list navigation", () => {
    expect(classifyNav(here, "/brands?category=ai-tools&page=2")).toBe("query");
    expect(classifyNav(here, "/brands")).toBe("query");
    expect(classifyNav(here, "/brands/?category=finance")).toBe("query");
  });

  it("shows nothing for the same document, a hash, or another origin", () => {
    expect(classifyNav(here, "/brands?category=ai-tools")).toBe("none");
    expect(classifyNav(here, "/brands/?category=ai-tools#top")).toBe("none");
    expect(classifyNav(here, "https://example.com/brands")).toBe("none");
    expect(classifyNav("not a url", "/brands")).toBe("none");
  });

  it("shows nothing for a link that opens the sign-in sheet, whatever its path", () => {
    expect(classifyNav(here, "/brands?category=ai-tools&signin=1")).toBe("none");
    expect(classifyNav(here, "/pricing?signin=1&next=%2Fdashboard")).toBe("none");
    expect(classifyNav("https://patronwire.com/", "/?signin=1")).toBe("none");
  });
});

describe("skeletonShape", () => {
  it("matches the layout of the page a link leads to", () => {
    expect(skeletonShape("/")).toBe("default");
    expect(skeletonShape("/pricing")).toBe("default");
    expect(skeletonShape("/dashboard")).toBe("default");
    expect(skeletonShape("/brands")).toBe("list");
    expect(skeletonShape("/brands/acme")).toBe("detail");
    expect(skeletonShape("/creators/some-show")).toBe("detail");
    expect(skeletonShape("/programs")).toBe("list");
    expect(skeletonShape("/programs/type/affiliate")).toBe("list");
    expect(skeletonShape("/programs/acme-creator-program")).toBe("detail");
    expect(skeletonShape("/podcast-sponsors/technology")).toBe("list");
    expect(skeletonShape("/new-sponsors")).toBe("list");
    expect(skeletonShape("/blog")).toBe("list");
    expect(skeletonShape("/blog/guides")).toBe("list");
    expect(skeletonShape("/blog/guides/how-to-pitch")).toBe("doc");
    expect(skeletonShape("/methodology")).toBe("doc");
    expect(skeletonShape("/faq/")).toBe("doc");
  });
});

/**
 * findResultsRegion only walks the tree (closest, querySelector, nextElementSibling) with tag and [attribute]
 * selectors, so a few lines of tree stand in for a browser here: the test environment has no DOM.
 */
class El {
  parent: El | null = null;
  children: El[] = [];
  isConnected = true;
  constructor(public tagName: string, public attrs: string[] = []) {}
  add<T extends El>(child: T): T {
    child.parent = this;
    this.children.push(child);
    return child;
  }
  matches(sel: string): boolean {
    const attr = /^\[(.+)\]$/.exec(sel);
    return attr ? this.attrs.includes(attr[1]) : this.tagName === sel.toUpperCase();
  }
  closest(sel: string): El | null {
    return this.matches(sel) ? this : (this.parent?.closest(sel) ?? null);
  }
  querySelector(sel: string): El | null {
    for (const c of this.children) {
      if (c.matches(sel)) return c;
      const deep = c.querySelector(sel);
      if (deep) return deep;
    }
    return null;
  }
  get nextElementSibling(): El | null {
    const sibs = this.parent?.children ?? [];
    return sibs[sibs.indexOf(this) + 1] ?? null;
  }
}
const find = (source: El | null) => findResultsRegion(source as unknown as Element) as unknown as El | null;

describe("findResultsRegion", () => {
  const g = globalThis as { HTMLElement?: unknown };
  const before = g.HTMLElement;
  beforeAll(() => {
    g.HTMLElement = El;
  });
  afterAll(() => {
    g.HTMLElement = before;
  });

  /** The layout of /brands and /programs: breadcrumbs, a filter pane, then the results section with its pager. */
  function directory() {
    const main = new El("MAIN");
    const wrap = main.add(new El("DIV"));
    wrap.add(new El("NAV"));
    const pane = wrap.add(new El("SECTION"));
    const select = pane.add(new El("LABEL", ["data-filter"])).add(new El("SELECT"));
    const chip = pane.add(new El("A"));
    const results = wrap.add(new El("SECTION"));
    results.add(new El("DIV"));
    const next = results.add(new El("NAV", ["data-results-nav"])).add(new El("A"));
    return { main, wrap, pane, select, chip, results, next };
  }

  it("finds the section after the filter pane, for a select and for a chip link in that pane", () => {
    const d = directory();
    expect(find(d.select)).toBe(d.results);
    expect(find(d.chip)).toBe(d.results);
  });

  it("finds the section a pagination link sits in", () => {
    const d = directory();
    expect(find(d.next)).toBe(d.results);
  });

  it("prefers a container the page marked data-results", () => {
    const d = directory();
    const marked = d.wrap.add(new El("DIV", ["data-results"]));
    expect(find(d.select)).toBe(marked);
    expect(find(marked.add(new El("A")))).toBe(marked);
  });

  it("does not guess on other layouts", () => {
    const main = new El("MAIN");
    const lone = main.add(new El("SECTION")).add(new El("A"));
    expect(find(lone)).toBeNull();
    // A filter pane with something other than a section after it.
    const pane = main.add(new El("SECTION"));
    const select = pane.add(new El("LABEL", ["data-filter"])).add(new El("SELECT"));
    main.add(new El("DIV"));
    expect(find(select)).toBeNull();
    // Outside <main> (the header), detached, or missing.
    expect(find(new El("A"))).toBeNull();
    const gone = directory();
    gone.select.isConnected = false;
    expect(find(gone.select)).toBeNull();
    expect(find(null)).toBeNull();
  });
});
