import type { Metadata } from "next";
import { CONTACT_EMAIL, CONTENT_UPDATED } from "@/content/site";
import { pageMeta } from "@/lib/seo/meta";
import { ProsePage } from "@/components/public/Prose";

const UA = "PatronWireBot/1.0 (+https://patronwire.com/bot)";

export const metadata: Metadata = pageMeta({
  title: "PatronWireBot — our crawler, and how to control it",
  description: "PatronWireBot reads public podcast and newsletter feeds and brand program pages. It follows robots.txt, waits between requests and backs off when asked to.",
  path: "/bot",
});

export default function BotPage() {
  return (
    <ProsePage
      title="PatronWireBot"
      eyebrow="Our crawler"
      path="/bot"
      updated={CONTENT_UPDATED}
      lede={<p>PatronWireBot is the crawler that collects public sponsorship evidence for PatronWire. Here is what it does, and how to limit or block it.</p>}
    >
      <h2 id="identify">How to recognise it</h2>
      <p>Every request sends this user agent:</p>
      <pre><code>{UA}</code></pre>

      <h2 id="what">What it fetches</h2>
      <ul>
        <li>Public podcast RSS feeds and newsletter RSS feeds or archives.</li>
        <li>Brands&apos; public creator, affiliate, ambassador and partnership pages, and the pages sponsor links redirect to (to find the brand&apos;s real domain).</li>
        <li>Public campaign listings and public job-board APIs.</li>
      </ul>
      <p>It never logs in, never submits forms, and never fetches pages behind a paywall. It keeps only short facts (a brand, a date, up to 280 characters of a disclosure, a link back) — never full pages.</p>

      <h2 id="manners">How it behaves</h2>
      <ul>
        <li><strong>robots.txt is respected</strong>, including <code>Disallow</code> rules for <code>PatronWireBot</code> or <code>*</code>.</li>
        <li><strong>One request at a time per site</strong>, with at least one second between requests.</li>
        <li><strong>Backs off</strong> exponentially when a site answers <code>429 Too Many Requests</code>.</li>
        <li><strong>How often it comes back:</strong> to a feed, between every few hours and once a week, depending on how often the feed publishes; to a program page, about once a day; to a job board, once a week at most.</li>
      </ul>

      <h2 id="block">How to block or limit it</h2>
      <p>To stop PatronWireBot from crawling your site, add this to your robots.txt:</p>
      <pre><code>{`User-agent: PatronWireBot\nDisallow: /`}</code></pre>
      <p>To keep it out of one section only, disallow that path instead. Changes apply from the next time we read your robots.txt.</p>

      <h2 id="contact">Contact</h2>
      <p>
        If PatronWireBot is causing you trouble, or you want something removed, email <a href={`mailto:${CONTACT_EMAIL}?subject=PatronWireBot`}>{CONTACT_EMAIL}</a>. Please include your domain and, if you can, a log line with the time of the request.
      </p>
    </ProsePage>
  );
}
