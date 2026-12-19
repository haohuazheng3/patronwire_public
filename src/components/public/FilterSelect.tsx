"use client";
/** A select whose options are links: picking one navigates (the hrefs are built on the server). */
import { useRouter } from "next/navigation";
import { useTransition } from "react";

export function FilterSelect({ label, value, options, id }: { label: string; value: string; options: { value: string; label: string; href: string }[]; id: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <label className="flex min-w-0 flex-col gap-1" htmlFor={id}>
      <span className="text-[.7rem] font-semibold uppercase tracking-[.12em] text-ink-3">{label}</span>
      <select
        id={id}
        className="select input !rounded-full !py-2 !pl-4 !pr-8 !text-sm"
        value={value}
        data-pending={pending ? "true" : undefined}
        style={pending ? { opacity: 0.7 } : undefined}
        onChange={(e) => {
          const opt = options.find((o) => o.value === e.target.value);
          if (opt) start(() => router.push(opt.href, { scroll: false }));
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
