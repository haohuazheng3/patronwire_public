"use client";
/**
 * A link that pages a result list (Pagination). The click brings the top of the list into view at once and the
 * navigation itself does not scroll: the skeleton, then the next page of results, show where the reader looks. With
 * the default scroll the page would jump to its very top, a screen or more above the list on a phone, and with the
 * list's skeleton rendered where the old page of results began nobody at the bottom of the list would see it.
 * Modified clicks (new tab) are left alone.
 */
import { PendingLink, type PendingLinkProps } from "./PendingLink";
import { revealResults } from "./navState";

export function ResultsLink({ onClick, ...props }: PendingLinkProps) {
  return (
    <PendingLink
      {...props}
      scroll={false}
      data-nav="results"
      onClick={(e) => {
        onClick?.(e);
        if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        revealResults(e.currentTarget);
      }}
    />
  );
}
