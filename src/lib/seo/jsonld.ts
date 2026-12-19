/**
 * JSON-LD builders for public pages (schema.org). Pure functions: tested in tests/public/jsonld.test.ts.
 * Entity rule: the author and publisher of everything is the PatronWire Organization (`/#org` in siteLd.ts);
 * never a made-up person. Only facts that are on the page go into structured data.
 */
import { SITE_URL, absUrl } from "./meta";

export type Ld = Record<string, unknown>;

const ORG_ID = `${SITE_URL}/#org`;
const WEBSITE_ID = `${SITE_URL}/#website`;

/**
 * Serialise for a <script type="application/ld+json">: escapes "<", ">" and "&" so a value containing
 * "</script>" (brand names and snippets come from public pages we do not control) cannot break out of the tag.
 */
export function ldJson(data: Ld | Ld[]): string {
  return JSON.stringify(data).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

export interface Crumb {
  name: string;
  path: string;
}

/** BreadcrumbList; Home is prepended when missing. */
export function breadcrumbLd(crumbs: Crumb[]): Ld {
  const list = crumbs[0]?.path === "/" ? crumbs : [{ name: "Home", path: "/" }, ...crumbs];
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: list.map((c, i) => ({ "@type": "ListItem", position: i + 1, name: c.name, item: absUrl(c.path) })),
  };
}

export interface Qa {
  q: string;
  a: string;
}

/** FAQPage; null when there are no questions (an empty FAQPage is invalid). */
export function faqLd(items: Qa[]): Ld | null {
  const qa = items.filter((x) => x.q.trim() && x.a.trim());
  if (qa.length === 0) return null;
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: qa.map((x) => ({ "@type": "Question", name: x.q, acceptedAnswer: { "@type": "Answer", text: x.a } })),
  };
}

export interface BrandLdInput {
  slug: string;
  name: string;
  domain: string;
  website: string | null;
  logoUrl: string | null;
  description: string | null;
  parentName?: string | null;
}

/** The brand page as a WebPage *about* the brand's Organization (we describe it; we are not it). */
export function brandPageLd(b: BrandLdInput, pageTitle: string, pageDescription: string, dateModified?: string): Ld {
  const url = absUrl(`/brands/${b.slug}`);
  const org: Ld = {
    "@type": "Organization",
    name: b.name,
    url: b.website ?? `https://${b.domain}`,
  };
  if (b.logoUrl && /^https?:\/\//.test(b.logoUrl)) org.logo = b.logoUrl;
  if (b.description) org.description = b.description;
  if (b.parentName) org.parentOrganization = { "@type": "Organization", name: b.parentName };
  const page: Ld = {
    "@context": "https://schema.org",
    "@type": "WebPage",
    "@id": `${url}#page`,
    url,
    name: pageTitle,
    description: pageDescription,
    isPartOf: { "@id": WEBSITE_ID },
    publisher: { "@id": ORG_ID },
    about: org,
    inLanguage: "en",
  };
  if (dateModified) page.dateModified = dateModified;
  return page;
}

export interface ListItemInput {
  name: string;
  path: string;
}

/** ItemList for a directory or ranking page (only the items rendered on the page). */
export function itemListLd(name: string, items: ListItemInput[], path: string): Ld | null {
  if (items.length === 0) return null;
  return {
    "@context": "https://schema.org",
    "@type": "ItemList",
    name,
    url: absUrl(path),
    numberOfItems: items.length,
    itemListElement: items.map((it, i) => ({ "@type": "ListItem", position: i + 1, name: it.name, url: absUrl(it.path) })),
  };
}

export interface ArticleLdInput {
  title: string;
  description: string;
  path: string;
  publishedAt: string;
  updatedAt?: string | null;
  image?: string | null;
  section?: string;
}

export function articleLd(a: ArticleLdInput): Ld {
  const url = absUrl(a.path);
  const out: Ld = {
    "@context": "https://schema.org",
    "@type": "Article",
    "@id": `${url}#article`,
    headline: a.title.slice(0, 110),
    description: a.description,
    url,
    mainEntityOfPage: url,
    datePublished: a.publishedAt,
    dateModified: a.updatedAt || a.publishedAt,
    author: { "@id": ORG_ID },
    publisher: { "@id": ORG_ID },
    isPartOf: { "@id": WEBSITE_ID },
    inLanguage: "en",
  };
  if (a.image) out.image = absUrl(a.image);
  if (a.section) out.articleSection = a.section;
  return out;
}

/** A Dataset description for /stats (counts we publish, with their window and update cadence). */
export function datasetLd(input: { name: string; description: string; path: string; dateModified?: string }): Ld {
  const out: Ld = {
    "@context": "https://schema.org",
    "@type": "Dataset",
    name: input.name,
    description: input.description,
    url: absUrl(input.path),
    creator: { "@id": ORG_ID },
    publisher: { "@id": ORG_ID },
    isAccessibleForFree: true,
    license: absUrl("/terms"),
  };
  if (input.dateModified) out.dateModified = input.dateModified;
  return out;
}
