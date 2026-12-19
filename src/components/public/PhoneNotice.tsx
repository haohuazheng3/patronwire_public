/**
 * An illustrative lock-screen notification. With real data it is built from an actual public sponsorship (and says
 * so); without data it is an obviously generic sample, labelled "Example" on the phone itself.
 */
import { LogoMark } from "@/components/brand/Logo";

export interface Notice {
  title: string;
  body: string;
}

export function PhoneNotice({ notice, caption, example }: { notice: Notice; caption: string; example: boolean }) {
  return (
    <figure className="mx-auto w-full max-w-[300px]">
      <div
        className="relative aspect-[9/17] overflow-hidden rounded-[44px] p-3 shadow-[var(--shadow-lift)]"
        style={{ background: "linear-gradient(160deg,#1c1a17 0%,#0d0c0b 100%)" }}
      >
        <div
          className="relative h-full overflow-hidden rounded-[34px]"
          style={{ background: "radial-gradient(120% 80% at 30% 0%, #3a2a22 0%, #1b1613 45%, #0f0d0b 100%)" }}
        >
          <div className="absolute left-1/2 top-2.5 h-6 w-24 -translate-x-1/2 rounded-full bg-black" aria-hidden="true" />
          <div className="pt-14 text-center text-[#f4f1ea]">
            <p className="text-xs opacity-70">Tuesday</p>
            <p className="font-[family-name:var(--font-serif)] text-6xl leading-none tracking-tight">9:41</p>
          </div>
          {example && (
            <p className="absolute left-1/2 top-[38%] -translate-x-1/2 rounded-full bg-white/10 px-2.5 py-1 text-[.65rem] font-semibold uppercase tracking-[.16em] text-white/80">
              Example
            </p>
          )}
          <div className="fade-in absolute inset-x-2.5 bottom-24 rounded-[22px] bg-white/80 p-3 text-[#17140f] shadow-lg backdrop-blur-xl" style={{ animationDelay: "500ms" }}>
            <div className="flex items-center gap-2">
              <LogoMark size={20} />
              <span className="text-[.7rem] font-semibold uppercase tracking-wider text-[#4a453d]">PatronWire</span>
              <span className="ml-auto text-[.7rem] text-[#7b756b]">now</span>
            </div>
            <p className="mt-1.5 text-[.85rem] font-semibold leading-snug">{notice.title}</p>
            <p className="mt-0.5 text-[.8rem] leading-snug text-[#4a453d]">{notice.body}</p>
          </div>
        </div>
      </div>
      <figcaption className="mt-3 text-center text-xs leading-relaxed text-ink-3">{caption}</figcaption>
    </figure>
  );
}
