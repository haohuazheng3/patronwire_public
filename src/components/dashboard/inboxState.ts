/**
 * The inbox list's state changes as pure functions (unit-tested in tests/alerts/inboxState.test.ts). The dashboard
 * keeps one InboxView across tab switches (Dashboard.tsx), and every change goes through a functional update, so an
 * Undo pressed seconds later, or a rollback after a failed request, works on the list as it is then — not on the
 * snapshot from when the button was drawn.
 */
import type { InboxFilter, InboxItem, InboxPage } from "@/lib/alerts/types";

export type InboxAction = "seen" | "unseen" | "save" | "unsave" | "dismiss" | "restore";

/** What the inbox shows: the filter and alert type chosen, and the loaded page for them. */
export interface InboxView {
  filter: InboxFilter;
  /** Event kind, "" = every type. */
  kind: string;
  page: InboxPage;
}

export function applyAction(it: InboxItem, a: InboxAction, now: string): InboxItem {
  switch (a) {
    case "seen": return { ...it, seenAt: it.seenAt ?? now };
    case "unseen": return { ...it, seenAt: null };
    case "save": return { ...it, savedAt: now, seenAt: it.seenAt ?? now };
    case "unsave": return { ...it, savedAt: null };
    case "dismiss": return { ...it, dismissedAt: now, seenAt: it.seenAt ?? now };
    case "restore": return { ...it, dismissedAt: null };
  }
}

export function isUnseen(it: InboxItem): boolean {
  return !it.seenAt && !it.dismissedAt;
}

/** Does the item belong in the list under this filter (and alert type)? */
export function belongs(it: InboxItem, f: InboxFilter, kind = ""): boolean {
  if (kind && it.kind !== kind) return false;
  if (f === "dismissed") return Boolean(it.dismissedAt);
  if (it.dismissedAt) return false;
  if (f === "saved") return Boolean(it.savedAt);
  return true; // "unseen" keeps an item seen a moment ago on screen until the next load
}

/**
 * The page with this version of the item: replaced where it is, removed when it no longer belongs, or put back in its
 * place (newest first, by id) when it belongs again — a dismissal undone, a restore in the dismissed view rolled back.
 * An item older than everything loaded stays out while more pages are still to load (it will come with them).
 */
export function upsertItem(p: InboxPage, item: InboxItem, f: InboxFilter, kind = ""): InboxPage {
  const has = p.items.some((x) => x.id === item.id);
  if (!belongs(item, f, kind)) return has ? { ...p, items: p.items.filter((x) => x.id !== item.id) } : p;
  if (has) return { ...p, items: p.items.map((x) => (x.id === item.id ? item : x)) };
  const at = p.items.findIndex((x) => x.id < item.id);
  if (at === -1 && p.nextCursor != null) return p;
  const items = [...p.items];
  items.splice(at === -1 ? items.length : at, 0, item);
  return { ...p, items };
}
