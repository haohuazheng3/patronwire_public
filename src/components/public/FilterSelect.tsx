"use client";
/**
 * A select whose options are links: picking one navigates (the hrefs are built on the server).
 *
 * The page it filters is rendered on the server, so the wait for the new list is the select's to show: the picked
 * option stays selected (a select bound to the server's value alone would snap back to the old option until the
 * page arrives), a spinner sits next to the label, and the pending navigation is announced (navState.ts) so
 * NavSkeleton swaps the result list for card skeletons. The root carries data-filter: the <section> holding it is
 * the filter pane, and the result list is looked up from there.
 */
import { useRouter } from "next/navigation";
import { useLayoutEffect, useOptimistic, useRef, useTransition } from "react";
import { announceNav } from "@/components/ui/navState";

export function FilterSelect({ label, value, options, id }: { label: string; value: string; options: { value: string; label: string; href: string }[]; id: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [picked, setPicked] = useOptimistic(value);
  const select = useRef<HTMLSelectElement>(null);
  const target = useRef<string | null>(null);

  useLayoutEffect(() => {
    const source = select.current;
    if (!pending || !target.current || !source) return;
    const href = new URL(target.current, window.location.href).href;
    announceNav({ href, pending: true, source, results: true });
    return () => announceNav({ href, pending: false, source, results: true });
  }, [pending]);

  return (
    <label className="flex min-w-0 flex-col gap-1" htmlFor={id} data-filter="">
      <span className="flex items-center gap-1.5 text-[.7rem] font-semibold uppercase tracking-[.12em] text-ink-3">
        {label}
        {pending && <span className="spinner" aria-hidden="true" />}
      </span>
      <select
        ref={select}
        id={id}
        className="select input !rounded-full !py-2 !pl-4 !pr-8 !text-sm"
        value={picked}
        aria-busy={pending || undefined}
        data-pending={pending ? "true" : undefined}
        style={pending ? { opacity: 0.7 } : undefined}
        onChange={(e) => {
          const opt = options.find((o) => o.value === e.target.value);
          if (!opt) return;
          target.current = opt.href;
          start(() => {
            setPicked(opt.value);
            router.push(opt.href, { scroll: false });
          });
        }}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}
