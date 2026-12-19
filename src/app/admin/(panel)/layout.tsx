import type { Metadata } from "next";
import type { ReactNode } from "react";
import { requireAdmin } from "@/lib/admin/guard";
import { waitingCounts } from "@/lib/admin/queries";
import { AdminNav } from "../_components/AdminNav";
import { AdminTools, Toaster } from "../_components/client";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Ops", robots: { index: false, follow: false } };

export default async function AdminLayout({ children }: { children: ReactNode }) {
  const who = await requireAdmin();
  // The numbers on the tabs. Never worth failing the whole console for: this is also how the owner looks at a
  // database in trouble (the pages below show their own error).
  const w = await waitingCounts().catch(() => null);
  return (
    <div className="mx-auto w-full max-w-[1400px] px-3 pt-4 sm:px-4">
      <div className="pane flex flex-wrap items-center gap-2 px-3 py-2">
        <span className="eyebrow pl-1 pr-1">Ops</span>
        <AdminNav badges={w ? { review: w.candidates + w.programs + w.disputed, errors: w.errors, messages: w.contact + w.optOuts } : {}} />
        <div className="ml-auto">
          <AdminTools via={who.via} email={who.email} />
        </div>
      </div>
      <div className="mt-4 space-y-4">{children}</div>
      <p className="mt-6 text-center text-[11px] text-ink-3">Times are relative to this page load · figures come straight from the database (or the object store) on every load</p>
      <Toaster />
    </div>
  );
}
