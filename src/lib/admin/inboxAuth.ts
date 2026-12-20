/**
 * The SPF verdict for the sender (the envelope MAIL FROM). Cloudflare's Authentication-Results can carry an
 * spf=none for the HELO name next to the real result, and the worker takes the first spf= it finds; the
 * Received-SPF header is the result for the envelope sender, so it wins when present. Pure.
 */
export function spfVerdict(headers: Record<string, string> | undefined, fromAuthResults: string | undefined): string | undefined {
  const received = /^\s*(pass|fail|softfail|neutral|none|temperror|permerror)\b/i.exec(headers?.["received-spf"] ?? "");
  return received ? received[1].toLowerCase() : fromAuthResults;
}
