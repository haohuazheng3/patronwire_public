import type { MetadataRoute } from "next";
import { SITE_URL, siteIndexable } from "@/lib/seo/meta";
import { robotsRules } from "@/lib/seo/robots";

/** Closed until NEXT_PUBLIC_INDEXABLE=1 (rules in lib/seo/robots.ts). */
export default function robots(): MetadataRoute.Robots {
  return robotsRules(siteIndexable(), SITE_URL);
}
