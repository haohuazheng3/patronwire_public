import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono, Instrument_Serif } from "next/font/google";
import { ClerkProvider } from "@clerk/nextjs";
import "./globals.css";
import { Header } from "@/components/site/Header";
import { Footer } from "@/components/site/Footer";
import { THEME_BOOT, THEME_COLORS } from "@/lib/theme";
import { siteLd } from "@/lib/seo/siteLd";
import { siteRobots } from "@/lib/seo/meta";
import { BRAND_SHORT } from "@/content/brand";
import { SignInHost } from "@/components/auth/SignInHost";
import { PwaBoot } from "@/components/pwa/PwaBoot";
import { Analytics } from "@/components/site/Analytics";
import { VersionWatch } from "@/components/site/VersionWatch";
import { NavSkeleton } from "@/components/ui/NavSkeleton";

// display "optional": no late font swap re-wrapping the H1 (CLS); cached after the first visit.
const geistSans = Geist({ variable: "--font-geist-sans", subsets: ["latin"], display: "optional" });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"], display: "optional" });
const serif = Instrument_Serif({ variable: "--font-instrument-serif", subsets: ["latin"], weight: "400", style: ["normal", "italic"], display: "optional" });

const SITE = process.env.NEXT_PUBLIC_SITE_URL ?? "https://patronwire.com";
const INDEXABLE = process.env.NEXT_PUBLIC_INDEXABLE === "1";

export const metadata: Metadata = {
  metadataBase: new URL(SITE),
  title: { default: "PatronWire — see which brands sponsor creators like you", template: "%s · PatronWire" },
  description: BRAND_SHORT,
  applicationName: "PatronWire",
  robots: siteRobots(INDEXABLE),
  openGraph: { type: "website", siteName: "PatronWire", url: SITE },
  twitter: { card: "summary_large_image" },
  icons: {
    icon: [{ url: "/icon.svg", type: "image/svg+xml" }, { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" }],
    apple: [{ url: "/icons/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
    // One-colour mark (pinned tabs and any surface that draws the logo in a single ink): bar + dot, no tile.
    other: [{ rel: "mask-icon", url: "/icons/icon-mono.svg", color: "#17140f" }],
  },
  manifest: "/manifest.webmanifest",
  appleWebApp: { capable: true, title: "PatronWire", statusBarStyle: "default" },
  formatDetection: { telephone: false },
};

export const viewport: Viewport = { themeColor: THEME_COLORS.light, width: "device-width", initialScale: 1, viewportFit: "cover" };

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable} ${serif.variable} h-full antialiased`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT }} />
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(siteLd) }} />
      </head>
      <body className="flex min-h-full flex-col">
        {/* prefetchUI={false}: our own email-code UI, no Clerk component is ever mounted, so its UI bundle never loads. */}
        <ClerkProvider publishableKey={process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY} prefetchUI={false} signInUrl="/?signin=1" signUpUrl="/?signin=1">
          <div className="field" aria-hidden="true" />
          <Header />
          <main className="flex-1 pb-16">
            {/* Stands in for the page while a navigation is pending; renders nothing otherwise. */}
            <NavSkeleton />
            {children}
          </main>
          <Footer />
          <SignInHost />
          <Analytics />
          <VersionWatch id={process.env.SITE_BUILD ?? ""} />
        </ClerkProvider>
        <PwaBoot />
      </body>
    </html>
  );
}
