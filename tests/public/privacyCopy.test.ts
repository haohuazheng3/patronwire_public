/**
 * The cookie and privacy pages describe what the code does. Every cookie, storage key and cache the site itself
 * writes is named on /cookies (a renamed or new key fails here until the page is updated), every company that
 * receives personal data is named on /privacy, and the consent banner says what the analytics tool records.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CHOICE_DAYS, CONSENT_COOKIE } from "@/lib/consent";
import { THEME_KEY } from "@/lib/theme";

const file = (path: string) => readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), "utf8");
const src = (path: string) => file(`src/${path}`);

/** Where each key is written, and the key. */
const OWN_STORAGE: [file: string, key: string][] = [
  ["src/lib/consent.ts", CONSENT_COOKIE],
  ["src/lib/theme.ts", THEME_KEY],
  ["src/components/auth/signInState.ts", "pw:signin:pending"],
  ["src/lib/push/client.ts", "pw:push:sync"],
  ["src/lib/push/client.ts", "pw:push:off"],
  ["src/lib/push/client.ts", "pw:push:signedout"],
  ["src/lib/push/client.ts", "pw:push:blocked"],
  ["src/lib/push/client.ts", "pw-push-off"],
  ["public/sw.js", "pw-push-receipts"],
  ["src/components/site/VersionWatch.tsx", "pw_reloaded_to"],
  ["src/lib/staleBuild.ts", "pw_chunk_retry"],
  ["src/components/billing/PurchaseTracked.tsx", "pw_purchases"],
  ["src/components/site/Analytics.tsx", "pw_fw_identified"],
  ["src/lib/track.ts", "pw_ai_source"],
];

/** Every place client code touches browser storage; a new file here needs a look at /cookies. */
const STORAGE_CALL = /\b(?:localStorage|sessionStorage)\.(?:setItem|getItem)\(|document\.cookie\s*=|caches\.open\(/;

describe("/cookies lists what the site stores", () => {
  const page = src("app/cookies/page.tsx");

  it("names every key the code writes", () => {
    for (const [path, key] of OWN_STORAGE) {
      expect(file(path).includes(key), `${path} no longer uses ${key}`).toBe(true);
      expect(page.includes(key), `/cookies does not mention ${key}`).toBe(true);
    }
  });

  it("names the analytics tool's own keys and the sign-in provider's cookies", () => {
    for (const key of ["_fw_vid", "_fw_sid", "_fw_la", "_fw_ex", "__client_uat", "__session", "__clerk_environment"]) expect(page.includes(key), key).toBe(true);
  });

  it("takes the length of the consent choice from the code", () => {
    expect(CHOICE_DAYS).toBeGreaterThan(0);
    expect(page).toContain("CHOICE_DAYS");
  });

  it("the components on every public page write nothing else", () => {
    const known = new Set([...OWN_STORAGE.map(([f]) => f), "src/components/site/Consent.tsx"]);
    const shell = [
      "src/components/site/Consent.tsx",
      "src/components/site/Analytics.tsx",
      "src/components/site/VersionWatch.tsx",
      "src/components/site/ThemeToggle.tsx",
      "src/components/site/Header.tsx",
      "src/components/site/Footer.tsx",
      "src/components/site/AuthNav.tsx",
      "src/components/public/ContactForm.tsx",
      "src/components/public/FollowButton.tsx",
      "src/components/public/LiveFeed.tsx",
      "src/components/public/BrandAccess.tsx",
      "src/components/ui/PendingLink.tsx",
    ];
    for (const f of shell) if (STORAGE_CALL.test(file(f))) expect(known.has(f), `${f} writes to browser storage`).toBe(true);
  });
});

describe("/privacy names who receives data", () => {
  const page = src("app/privacy/page.tsx");

  it("lists every outside service the code sends personal data to", () => {
    for (const name of ["Clerk", "Stripe", "FlowGlance", "Resend", "Vercel", "Neon", "Cloudflare"]) expect(page.includes(name), name).toBe(true);
  });

  it("says the contact and removal forms keep the sender's IP address", () => {
    const forms = page.slice(page.indexOf('id="forms"'));
    expect(forms.slice(0, 1500)).toMatch(/IP address/);
  });

  it("links to the cookie page and gives a contact address", () => {
    expect(page).toContain('href="/cookies"');
    expect(page).toContain("CONTACT_EMAIL");
  });
});

describe("the consent banner", () => {
  const banner = src("components/site/Consent.tsx");

  it("names the tool, what it records, and that nothing loads without a yes", () => {
    expect(banner).toContain("May we record how you use this site?");
    expect(banner).toMatch(/FlowGlance, our only analytics tool, records the pages you open, what you click, how far you scroll and what you enter in forms\./);
    expect(banner).toContain("Nothing loads unless you accept.");
  });
});
