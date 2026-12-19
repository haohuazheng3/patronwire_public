import { ldJson, type Ld } from "@/lib/seo/jsonld";

/** Structured data blocks. Nulls are skipped; values are escaped so page data cannot close the script tag. */
export function JsonLd({ data }: { data: Ld | null | (Ld | null)[] }) {
  const list = (Array.isArray(data) ? data : [data]).filter((d): d is Ld => d !== null);
  return (
    <>
      {list.map((d, i) => (
        <script key={i} type="application/ld+json" dangerouslySetInnerHTML={{ __html: ldJson(d) }} />
      ))}
    </>
  );
}
