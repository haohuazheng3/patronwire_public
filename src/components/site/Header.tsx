import { PendingLink } from "@/components/ui/PendingLink";
import { Logo } from "@/components/brand/Logo";
import { AuthNav } from "./AuthNav";
import { ThemeToggle } from "./ThemeToggle";

export const NAV = [
  { href: "/brands", label: "Brands" },
  { href: "/feed", label: "Live feed" },
  { href: "/programs", label: "Programs" },
  { href: "/pricing", label: "Pricing" },
];

/** A floating pill that hangs over the field; the page scrolls under it. */
export function Header() {
  return (
    <header className="sticky top-0 z-40 pt-[max(0.75rem,env(safe-area-inset-top))]">
      <div className="container-site">
        <nav className="pane flex h-14 items-center gap-2 rounded-full pl-4 pr-2" aria-label="Main">
          <PendingLink href="/" className="mr-2 shrink-0" aria-label="PatronWire home">
            <Logo size={26} />
          </PendingLink>
          <ul className="hidden items-center gap-0.5 md:flex">
            {NAV.map((n) => (
              <li key={n.href}>
                <PendingLink href={n.href} className="btn btn-quiet btn-sm">
                  {n.label}
                </PendingLink>
              </li>
            ))}
          </ul>
          <div className="ml-auto flex items-center gap-1">
            <ThemeToggle />
            <AuthNav />
          </div>
        </nav>
        <ul className="mt-2 flex gap-1 overflow-x-auto px-1 md:hidden [scrollbar-width:none]" aria-label="Sections">
          {NAV.map((n) => (
            <li key={n.href} className="shrink-0">
              <PendingLink href={n.href} className="chip chip-sm">{n.label}</PendingLink>
            </li>
          ))}
        </ul>
      </div>
    </header>
  );
}
