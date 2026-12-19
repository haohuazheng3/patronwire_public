"use client";
import { useEffect, useRef, useState } from "react";

/** The one primary action of the sign-in pane: shows it is working the instant it is pressed. */
export function LoginButton() {
  const [pending, setPending] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const form = ref.current?.form;
    if (!form) return;
    const onSubmit = () => setPending(true);
    // Coming back with the browser's back button restores the page from cache: undo the pending look.
    const onShow = () => setPending(false);
    form.addEventListener("submit", onSubmit);
    window.addEventListener("pageshow", onShow);
    return () => {
      form.removeEventListener("submit", onSubmit);
      window.removeEventListener("pageshow", onShow);
    };
  }, []);
  return (
    <button ref={ref} type="submit" className="btn btn-primary mt-6 w-full" data-pending={pending ? "true" : undefined} aria-busy={pending}>
      {pending ? "Opening…" : "Open the console"}
    </button>
  );
}
