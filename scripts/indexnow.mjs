#!/usr/bin/env node
/**
 * IndexNow (Bing, Yandex, Seznam, Naver, Yep…): push every sitemap URL, or the URLs given as arguments.
 * The key is public by design: it must be served at https://patronwire.com/<INDEXNOW_KEY>.txt (deploy.yml writes
 * public/<key>.txt from the INDEXNOW_KEY GitHub variable). The hourly cycle pings changed URLs itself; this script
 * is for one-off full pushes.
 *
 *   INDEXNOW_KEY=… node scripts/indexnow.mjs                  # every URL in the live sitemap
 *   INDEXNOW_KEY=… node scripts/indexnow.mjs /brands/notion   # just these paths
 */
const SITE = (process.env.NEXT_PUBLIC_SITE_URL || "https://patronwire.com").replace(/\/$/, "");
const HOST = new URL(SITE).hostname;
const KEY = process.env.INDEXNOW_KEY ?? "";
// The IndexNow spec's shape, the same one next.config.ts rewrites to /api/indexnow-key and deploy.yml writes to public/.
if (!/^[A-Za-z0-9-]{8,128}$/.test(KEY)) {
  console.error("INDEXNOW_KEY must be set: 8-128 characters of a-z, A-Z, 0-9, - (generate one: openssl rand -hex 16)");
  process.exit(1);
}

// The key file has to be live first, or every search engine rejects the push (403).
const check = await fetch(`${SITE}/${KEY}.txt`, { redirect: "manual" });
if (!check.ok || (await check.text()).trim() !== KEY) {
  console.error(`${SITE}/${KEY}.txt is not serving the key (HTTP ${check.status}); deploy the key file first`);
  process.exit(1);
}

let urls = process.argv.slice(2).map((p) => (p.startsWith("http") ? p : SITE + (p.startsWith("/") ? p : `/${p}`)));
if (urls.length === 0) {
  const index = await (await fetch(`${SITE}/sitemap.xml`)).text();
  const locs = [...index.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].trim());
  // A sitemap index lists child sitemaps: expand them one level.
  if (/<sitemapindex/i.test(index)) {
    urls = [];
    for (const sm of locs) {
      const xml = await (await fetch(sm)).text();
      urls.push(...[...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].trim()));
    }
  } else urls = locs;
}
urls = [...new Set(urls)].filter((u) => {
  try {
    return new URL(u).hostname === HOST;
  } catch {
    return false;
  }
});
if (urls.length === 0) {
  console.log("no URLs to submit");
  process.exit(0);
}

for (let i = 0; i < urls.length; i += 10000) {
  const urlList = urls.slice(i, i + 10000);
  const r = await fetch("https://api.indexnow.org/indexnow", {
    method: "POST",
    headers: { "content-type": "application/json; charset=utf-8" },
    body: JSON.stringify({ host: HOST, key: KEY, keyLocation: `${SITE}/${KEY}.txt`, urlList }),
  });
  console.log(`IndexNow ${urlList.length} URLs → ${r.status} ${r.statusText}`, (await r.text()).slice(0, 200));
}
