/** Organization + WebSite JSON-LD on every page: who PatronWire is, for search and answer engines. */
import { BRAND_ONE_LINER, BRAND_SHORT } from "@/content/brand";

const SITE = process.env.NEXT_PUBLIC_SITE_URL ?? "https://patronwire.com";

/** The one-sentence definition (content/brand.ts), under the name older imports use. */
export const CATEGORY_SENTENCE = BRAND_ONE_LINER;

export const siteLd = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "Organization",
      "@id": `${SITE}/#org`,
      name: "PatronWire",
      url: SITE,
      logo: `${SITE}/icons/icon-512.png`,
      description: BRAND_ONE_LINER,
      email: "contact@patronwire.com",
      contactPoint: [{ "@type": "ContactPoint", contactType: "customer support", email: "contact@patronwire.com", url: `${SITE}/contact` }],
    },
    {
      "@type": "WebSite",
      "@id": `${SITE}/#website`,
      name: "PatronWire",
      url: SITE,
      description: BRAND_SHORT,
      publisher: { "@id": `${SITE}/#org` },
      inLanguage: "en",
    },
  ],
};
