import { PendingLink } from "@/components/ui/PendingLink";
import { Logo } from "@/components/brand/Logo";
import { CATEGORIES } from "@/lib/intel/taxonomy";
import { TrackingChoice } from "@/components/site/Consent";

const COLS: { title: string; links: { href: string; label: string }[] }[] = [
  {
    title: "Product",
    links: [
      { href: "/brands", label: "Brand directory" },
      { href: "/feed", label: "Live sponsorship feed" },
      { href: "/programs", label: "Creator programs" },
      { href: "/pricing", label: "Pricing" },
      { href: "/how-it-works", label: "How it works" },
      { href: "/methodology", label: "Methodology" },
      { href: "/install", label: "Get the app" },
    ],
  },
  {
    title: "Company",
    links: [
      { href: "/about", label: "About" },
      { href: "/faq", label: "FAQ" },
      { href: "/blog", label: "Blog" },
      { href: "/contact", label: "Contact" },
    ],
  },
  {
    title: "Legal",
    links: [
      { href: "/privacy", label: "Privacy" },
      { href: "/terms", label: "Terms" },
      { href: "/cookies", label: "Cookies" },
      { href: "/refunds", label: "Refunds" },
    ],
  },
];

export function Footer() {
  const cats = CATEGORIES.filter((c) => c.slug !== "other").slice(0, 10);
  return (
    <footer className="container-site pb-[max(2rem,env(safe-area-inset-bottom))] pt-10">
      <div className="pane pane-xl p-7 sm:p-10">
        <div className="grid gap-10 md:grid-cols-[1.3fr_repeat(4,1fr)]">
          <div>
            <Logo />
            <p className="mt-4 max-w-xs text-sm leading-relaxed text-ink-3">
              Sponsorship intelligence for independent creators: which brands are paying creators like you, and an alert the day they start.
            </p>
          </div>
          <div>
            <p className="eyebrow mb-3">Categories</p>
            <ul className="space-y-2 text-sm">
              {cats.map((c) => (
                <li key={c.slug}><PendingLink href={`/sponsors/${c.slug}`} className="text-ink-2 hover:text-ink">{c.name}</PendingLink></li>
              ))}
            </ul>
          </div>
          {COLS.map((col) => (
            <div key={col.title}>
              <p className="eyebrow mb-3">{col.title}</p>
              <ul className="space-y-2 text-sm">
                {col.links.map((l) => (
                  <li key={l.href}><PendingLink href={l.href} className="text-ink-2 hover:text-ink">{l.label}</PendingLink></li>
                ))}
              </ul>
            </div>
          ))}
        </div>
        <div className="hairline mt-10 flex flex-col gap-2 pt-6 text-xs text-ink-3 sm:flex-row sm:items-center sm:justify-between">
          <p>© {new Date().getFullYear()} PatronWire. Brand names belong to their owners; we link to public sources.</p>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <TrackingChoice />
            <a href="mailto:contact@patronwire.com" className="hover:text-ink">contact@patronwire.com</a>
          </div>
        </div>
      </div>
    </footer>
  );
}
