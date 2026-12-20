"use client";
/**
 * Contact form → POST /api/contact {email, topic, message, website} (the API contract). `website` is a honeypot:
 * hidden from people, filled by bots, dropped by the server. Feedback is instant (the button changes on press);
 * a failure keeps what was typed and offers the email address instead.
 *
 * Topic values are the route's enum (lib/public/contactTopics.ts). The form also works before hydration or without
 * JS: it is a real POST to /api/contact (never a GET — email and message must not end up in a URL), which answers
 * with 303 → /contact?ok=1 (or ?error=…); this component reads that on mount and shows the matching message.
 */
import { useEffect, useState } from "react";
import { CONTACT_BACK, CONTACT_TOPICS, DEFAULT_CONTACT_TOPIC, contactResult } from "@/lib/public/contactTopics";

const RATE_LIMITED = "Too many messages from your network just now. Please try again in a few minutes, or email us.";

export function ContactForm({ email, replyPromise }: { email: string; replyPromise: string }) {
  const [state, setState] = useState<"idle" | "busy" | "done" | "error">("idle");
  const [errMsg, setErrMsg] = useState("");

  // Back from a no-JS form post: show what happened, then drop the query so a reload doesn't repeat it.
  useEffect(() => {
    const t = window.setTimeout(() => {
      const r = contactResult(window.location.search);
      if (!r) return;
      if (r.kind === "sent") setState("done");
      else {
        setErrMsg(r.code === "rate_limited" ? RATE_LIMITED : "Your message didn't go through.");
        setState("error");
      }
      window.history.replaceState(null, "", window.location.pathname);
    }, 0);
    return () => window.clearTimeout(t);
  }, []);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (state === "busy") return;
    const f = new FormData(e.currentTarget);
    const body = {
      email: String(f.get("email") ?? "").trim(),
      topic: String(f.get("topic") ?? ""),
      message: String(f.get("message") ?? "").trim(),
      website: String(f.get("website") ?? ""),
    };
    setState("busy");
    try {
      const r = await fetch("/api/contact", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      if (r.status === 429) {
        setErrMsg(RATE_LIMITED);
        setState("error");
        return;
      }
      if (!r.ok) throw new Error(String(r.status));
      setState("done");
    } catch {
      setErrMsg("Your message didn't go through.");
      setState("error");
    }
  }

  if (state === "done") {
    return (
      <div className="pane-2 fade-in p-6" role="status">
        <p className="h3">Thanks — your message is in.</p>
        <p className="mt-2 text-ink-2">A person reads every message. {replyPromise}</p>
      </div>
    );
  }

  return (
    <form action="/api/contact" method="post" onSubmit={submit} className="space-y-4" noValidate={false}>
      <input type="hidden" name="back" value={CONTACT_BACK} />
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor="c-email">Your email</label>
          <input id="c-email" className="input" name="email" type="email" autoComplete="email" required maxLength={200} placeholder="you@example.com" />
        </div>
        <div>
          <label className="label" htmlFor="c-topic">Topic</label>
          <select id="c-topic" className="select input" name="topic" defaultValue={DEFAULT_CONTACT_TOPIC}>
            {CONTACT_TOPICS.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div>
        <label className="label" htmlFor="c-message">Message</label>
        <textarea id="c-message" className="textarea" name="message" required minLength={5} maxLength={5000} placeholder="How can we help?" />
      </div>
      {/* Honeypot: off-screen, skipped by keyboard and assistive tech. */}
      <div aria-hidden="true" className="absolute -left-[10000px] h-px w-px overflow-hidden">
        <label htmlFor="c-website">Website</label>
        <input id="c-website" type="text" name="website" tabIndex={-1} autoComplete="off" />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" className="btn btn-primary" data-pending={state === "busy" ? "true" : undefined} disabled={state === "busy"}>
          {state === "busy" ? "Sending" : "Send message"}
        </button>
        {state === "error" && (
          <p className="text-sm text-bad" role="alert">
            {errMsg} Email <a className="underline underline-offset-4" href={`mailto:${email}`}>{email}</a> instead.
          </p>
        )}
      </div>
    </form>
  );
}
