import { describe, expect, it } from "vitest";
import type { InboxItem, InboxPage } from "@/lib/alerts/types";
import { applyAction, belongs, isUnseen, upsertItem } from "@/components/dashboard/inboxState";

const NOW = "2026-12-19T12:00:00.000Z";

function item(id: number, over: Partial<InboxItem> = {}): InboxItem {
  return {
    id,
    kind: "sponsorship",
    kindName: "New sponsorship",
    reason: "Matches your rule “Small pods”",
    mode: "weekly",
    state: "digested",
    viaFollow: false,
    createdAt: NOW,
    seenAt: null,
    savedAt: null,
    dismissedAt: null,
    locked: false,
    unlocksAt: null,
    event: null,
    ...over,
  };
}

const page = (ids: number[], nextCursor: number | null = null): InboxPage => ({ items: ids.map((id) => item(id)), nextCursor, unseen: ids.length });
const ids = (p: InboxPage) => p.items.map((x) => x.id);

describe("inbox actions", () => {
  it("applies seen / save / dismiss / restore", () => {
    const it0 = item(1);
    expect(applyAction(it0, "seen", NOW).seenAt).toBe(NOW);
    expect(applyAction(it0, "save", NOW)).toMatchObject({ savedAt: NOW, seenAt: NOW });
    const dismissed = applyAction(it0, "dismiss", NOW);
    expect(dismissed).toMatchObject({ dismissedAt: NOW, seenAt: NOW });
    expect(applyAction(dismissed, "restore", NOW).dismissedAt).toBeNull();
    expect(isUnseen(it0)).toBe(true);
    expect(isUnseen(dismissed)).toBe(false);
  });

  it("knows what belongs under each filter and alert type", () => {
    expect(belongs(item(1, { dismissedAt: NOW }), "all")).toBe(false);
    expect(belongs(item(1, { dismissedAt: NOW }), "dismissed")).toBe(true);
    expect(belongs(item(1, { savedAt: NOW }), "saved")).toBe(true);
    expect(belongs(item(1), "saved")).toBe(false);
    expect(belongs(item(1), "all", "program_opened")).toBe(false);
    expect(belongs(item(1), "all", "sponsorship")).toBe(true);
  });
});

describe("upsertItem", () => {
  it("removes a dismissed match from the list and puts it back in its place on Undo", () => {
    const p0 = page([9, 7, 5, 3]);
    const dismissed = applyAction(p0.items[1], "dismiss", NOW);
    const p1 = upsertItem(p0, dismissed, "all");
    expect(ids(p1)).toEqual([9, 5, 3]);
    // Undo, seconds later, on the list as it is then.
    const p2 = upsertItem(p1, applyAction(dismissed, "restore", NOW), "all");
    expect(ids(p2)).toEqual([9, 7, 5, 3]);
    expect(p2.items[1].dismissedAt).toBeNull();
  });

  it("puts a restored match back at the end only when nothing older is still to load", () => {
    const restored = item(1);
    expect(ids(upsertItem(page([9, 7]), restored, "all"))).toEqual([9, 7, 1]);
    expect(ids(upsertItem(page([9, 7], 7), restored, "all"))).toEqual([9, 7]);
    expect(ids(upsertItem(page([]), item(4), "all"))).toEqual([4]);
  });

  it("replaces in place, and rolls back only the one item (other changes made meanwhile stay)", () => {
    const p0 = page([9, 7, 5]);
    const saved = applyAction(p0.items[0], "save", NOW);
    const p1 = upsertItem(p0, saved, "all");
    const seen = applyAction(p1.items[2], "seen", NOW);
    const p2 = upsertItem(p1, seen, "all");
    // The save fails: the original item comes back, the later "seen" on another item stays.
    const p3 = upsertItem(p2, p0.items[0], "all");
    expect(p3.items[0].savedAt).toBeNull();
    expect(p3.items[2].seenAt).toBe(NOW);
  });

  it("keeps an unchanged page when an item that does not belong is not there", () => {
    const p0 = page([9]);
    expect(upsertItem(p0, item(5, { dismissedAt: NOW }), "all")).toBe(p0);
    expect(ids(upsertItem(page([9, 5], null), item(5, { dismissedAt: NOW }), "dismissed"))).toEqual([9, 5]);
  });
});
