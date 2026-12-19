"use client";
import { usePathname } from "next/navigation";
import { PendingLink } from "@/components/ui/PendingLink";

export const ADMIN_TABS = [
  { href: "/admin", label: "Overview", badge: null },
  { href: "/admin/review", label: "Review", badge: "review" },
  { href: "/admin/pipeline", label: "Pipeline", badge: null },
  { href: "/admin/sources", label: "Sources", badge: null },
  { href: "/admin/errors", label: "Errors", badge: "errors" },
  { href: "/admin/users", label: "Users", badge: null },
  { href: "/admin/messages", label: "Messages", badge: "messages" },
  { href: "/admin/inbox", label: "Inbox", badge: null },
  { href: "/admin/logs", label: "Logs", badge: null },
] as const;

export type BadgeKey = "review" | "errors" | "messages";

/** Section tabs; a number on a tab = work waiting there (review queue, open errors, unanswered messages). */
export function AdminNav({ badges }: { badges: Partial<Record<BadgeKey, number>> }) {
  const path = usePathname() ?? "/admin";
  return (
    <nav className="flex flex-wrap gap-1" aria-label="Admin sections">
      {ADMIN_TABS.map((t) => {
        const on = t.href === "/admin" ? path === "/admin" : path.startsWith(t.href);
        const n = t.badge ? badges[t.badge] ?? 0 : 0;
        return (
          <PendingLink key={t.href} href={t.href} className="chip !px-3 !py-1.5 !text-xs" data-on={on ? "true" : undefined} aria-current={on ? "page" : undefined}>
            {t.label}
            {n > 0 && (
              <b className={`num ml-0.5 ${on ? "" : t.badge === "errors" ? "text-bad" : "text-warn"}`} title={`${n} waiting`}>
                {n > 99 ? "99+" : n}
              </b>
            )}
          </PendingLink>
        );
      })}
    </nav>
  );
}
