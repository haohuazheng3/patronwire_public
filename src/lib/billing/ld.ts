/** JSON-LD for /pricing: the product with one Offer per plan × interval, and the billing FAQ. Pure. */
import { PAID_PLANS, PLANS, type Interval } from "../plans";
import type { Faq } from "./faq";

const UNIT: Record<Interval, { code: string; duration: string; word: string }> = {
  month: { code: "MON", duration: "P1M", word: "monthly" },
  year: { code: "ANN", duration: "P1Y", word: "yearly" },
};

export function productLd(site: string, description: string) {
  const url = `${site}/pricing`;
  const offers: Record<string, unknown>[] = [
    {
      "@type": "Offer",
      name: `PatronWire ${PLANS.free.name}`,
      description: PLANS.free.tagline,
      price: "0.00",
      priceCurrency: "USD",
      url,
      availability: "https://schema.org/InStock",
    },
  ];
  for (const p of PAID_PLANS) {
    for (const i of ["month", "year"] as Interval[]) {
      const price = i === "month" ? PLANS[p].monthly : PLANS[p].yearly;
      offers.push({
        "@type": "Offer",
        name: `PatronWire ${PLANS[p].name} (${UNIT[i].word})`,
        description: PLANS[p].tagline,
        price: price.toFixed(2),
        priceCurrency: "USD",
        url,
        availability: "https://schema.org/InStock",
        priceSpecification: {
          "@type": "UnitPriceSpecification",
          price,
          priceCurrency: "USD",
          unitCode: UNIT[i].code,
          billingDuration: UNIT[i].duration,
        },
      });
    }
  }
  return {
    "@context": "https://schema.org",
    "@type": "Product",
    "@id": `${url}#product`,
    name: "PatronWire",
    description,
    url,
    image: `${site}/icons/icon-512.png`,
    brand: { "@type": "Brand", name: "PatronWire" },
    category: "Sponsorship intelligence software",
    offers,
  };
}

export function faqLd(items: Faq[]) {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: items.map((f) => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })),
  };
}

/** Safe inside <script type="application/ld+json">: no "</script>" can close the tag early. */
export function ldJson(data: unknown): string {
  return JSON.stringify(data).replace(/</g, "\\u003c");
}
