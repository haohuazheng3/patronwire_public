"use client";
/**
 * Downloads a CSV export (GET /api/me/export). The request is made with fetch, not a plain link, so a refusal (the
 * plan has no exports, the month's are used, the directory is unavailable) comes back as a sentence for a toast
 * instead of a page of JSON, and the month's count can be read from the response.
 */
import { describe } from "./api";

export type ExportOutcome = { ok: true; used: number | null; limit: number | null } | { ok: false; status: number; message: string };

const header = (res: Response, name: string) => {
  const n = Number(res.headers.get(name));
  return res.headers.has(name) && Number.isFinite(n) ? n : null;
};

export async function downloadExport(query: string): Promise<ExportOutcome> {
  let res: Response;
  try {
    res = await fetch(`/api/me/export?${query}`, { cache: "no-store" });
  } catch {
    return { ok: false, status: 0, message: describe(0, null) };
  }
  if (!res.ok) {
    const j = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    return { ok: false, status: res.status, message: describe(res.status, j) };
  }
  let blob: Blob;
  try {
    blob = await res.blob();
  } catch {
    return { ok: false, status: 0, message: describe(0, null) };
  }
  const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? "patronwire-export.csv";
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.rel = "noopener";
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Safari reads the blob after the click returns.
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return { ok: true, used: header(res, "x-exports-used"), limit: header(res, "x-exports-limit") };
}
