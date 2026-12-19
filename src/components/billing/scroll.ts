/**
 * Scrolling a plan card into view. Smooth only when the person has not asked for reduced motion: globals.css's
 * prefers-reduced-motion rule covers CSS animations and transitions, not a smooth scroll started from script.
 */
export function scrollBehavior(): ScrollBehavior {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return "auto";
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
}

/** The pricing card of a plan (id="plan-…"), centred. */
export function scrollToPlan(plan: string): void {
  document.getElementById(`plan-${plan}`)?.scrollIntoView({ behavior: scrollBehavior(), block: "center" });
}
