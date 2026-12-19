import { MOMENTUM_LABEL, PROGRAM_STATUS_LABEL, platformLabel } from "@/lib/public/format";
import { PlatformIcon } from "./Icon";

export function MomentumChip({ momentum, size = "sm" }: { momentum: string; size?: "sm" | "md" }) {
  const m = MOMENTUM_LABEL[momentum] ?? MOMENTUM_LABEL.dormant;
  const tone =
    momentum === "active" ? "chip-ok" : momentum === "new" ? "chip-accent" : "";
  return (
    <span className={`chip chip-static ${tone} ${size === "sm" ? "!px-2.5 !py-1 !text-[.74rem]" : ""}`} title={m.describe}>
      {momentum === "active" && <span className="dot dot-ok !h-1.5 !w-1.5" aria-hidden="true" />}
      {m.label}
    </span>
  );
}

export function PlatformChip({ platform }: { platform: string }) {
  return (
    <span className="chip chip-static !px-2.5 !py-1 !text-[.74rem]">
      <PlatformIcon platform={platform} size={12} />
      {platformLabel(platform)}
    </span>
  );
}

export function StatusChip({ status }: { status: string }) {
  const tone = status === "open" ? "chip-ok" : "";
  return (
    <span className={`chip chip-static ${tone} !px-2.5 !py-1 !text-[.74rem]`}>
      {status === "open" && <span className="dot dot-ok !h-1.5 !w-1.5" aria-hidden="true" />}
      {PROGRAM_STATUS_LABEL[status] ?? status}
    </span>
  );
}

/** A small, quiet tag. */
export function Tag({ children, title }: { children: React.ReactNode; title?: string }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-fill-1 px-2 py-0.5 text-[.72rem] font-medium text-ink-2 ring-1 ring-line" title={title}>
      {children}
    </span>
  );
}
