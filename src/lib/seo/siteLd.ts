/** Organization + WebSite JSON-LD on every page: who PatronWire is, for search and answer engines. */
const SITE = process.env.NEXT_PUBLIC_SITE_URL ?? "https://patronwire.com";

export const CATEGORY_SENTENCE =
  "PatronWire is a sponsorship intelligence service for independent creators: it tracks which brands sponsor podcasts and newsletters and which run creator programs, shows the public evidence, and alerts creators to brands paying creators in their niche — and, where public size signals exist, at their size.";

export const siteLd = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "Organization",
      "@id": `${SITE}/#org`,
      name: "PatronWire",
      url: SITE,
      logo: `${SITE}/icons/icon-512.png`,
      description: CATEGORY_SENTENCE,
      email: "contact@patronwire.com",
      contactPoint: [{ "@type": "ContactPoint", contactType: "customer support", email: "contact@patronwire.com", url: `${SITE}/contact` }],
    },
    {
      "@type": "WebSite",
      "@id": `${SITE}/#website`,
      name: "PatronWire",
      url: SITE,
      publisher: { "@id": `${SITE}/#org` },
      inLanguage: "en",
    },
  ],
};
