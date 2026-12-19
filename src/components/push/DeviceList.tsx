"use client";
/**
 * The member's devices with notifications on (and the ones switched off lately, with why). "Remove" is optimistic:
 * the row goes at the tap and comes back with a message if the server says no. Refreshes itself when this device is
 * turned on or off (PUSH_CHANGED).
 */
import { useCallback, useEffect, useState } from "react";
import type { DeviceView } from "@/lib/alerts/types";
import { PUSH_CHANGED, currentSubscription } from "@/lib/push/client";
import { endpointHash } from "@/lib/push/policy";

const ago = (iso: string | null): string | null => {
  if (!iso) return null;
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 90) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86_400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86_400)} days ago`;
};

export function DeviceList({ initial, onError }: { initial: DeviceView[]; onError?: (msg: string) => void }) {
  const [devices, setDevices] = useState<DeviceView[]>(initial);
  const [mine, setMine] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/push/subscribe", { cache: "no-store" });
      if (res.ok) setDevices(((await res.json()) as { devices: DeviceView[] }).devices ?? []);
    } catch {
      /* keep what we have */
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let gone = false;
    void currentSubscription().then((s) => {
      if (!gone && s) setMine(endpointHash(s.endpoint));
    });
    const onChange = () => {
      void refresh();
      void currentSubscription().then((s) => !gone && setMine(s ? endpointHash(s.endpoint) : null));
    };
    window.addEventListener(PUSH_CHANGED, onChange);
    return () => {
      gone = true;
      window.removeEventListener(PUSH_CHANGED, onChange);
    };
  }, [refresh]);

  const remove = async (d: DeviceView) => {
    const before = devices;
    setDevices((xs) => xs.filter((x) => x.id !== d.id));
    try {
      const res = await fetch("/api/push/subscribe", { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: d.id }) });
      if (!res.ok) throw new Error();
      if (d.endpointHash === mine) window.dispatchEvent(new Event(PUSH_CHANGED));
    } catch {
      setDevices(before);
      onError?.("Could not remove that device. Try again.");
    }
  };

  if (devices.length === 0) {
    return <p className="text-sm text-ink-3">{loading ? "Loading devices…" : "No device has notifications on yet. Alerts go to your email until one does."}</p>;
  }
  return (
    <ul className="divide-y divide-line">
      {devices.map((d) => {
        const off = Boolean(d.disabledAt);
        const delivered = ago(d.lastDeliveredAt);
        return (
          <li key={d.id} className="flex items-center justify-between gap-3 py-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
                <span className={`dot ${off ? "dot-bad" : "dot-ok"}`} aria-hidden />
                <span className="truncate">{d.label}</span>
                {d.endpointHash === mine && <span className="chip chip-static px-2 py-0.5 text-[11px]">This device</span>}
              </div>
              <p className="mt-0.5 text-xs text-ink-3">
                {off ? `Stopped accepting notifications ${ago(d.disabledAt)}. Turn them on again on that device.` : delivered ? `Last confirmed delivery ${delivered}` : `Added ${ago(d.createdAt)}`}
              </p>
            </div>
            <button type="button" className="btn btn-quiet btn-sm shrink-0" onClick={() => void remove(d)} aria-label={`Remove ${d.label}`}>
              Remove
            </button>
          </li>
        );
      })}
    </ul>
  );
}
