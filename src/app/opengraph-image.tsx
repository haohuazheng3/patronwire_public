import { ImageResponse } from "next/og";

export const alt = "PatronWire — see which brands sponsor creators like you";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

/** The default social card: the promise on the warm field, with the wire and its signal. */
export default function SiteOg() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: 72,
          background: "radial-gradient(130% 80% at 50% -10%, #fbfaf6 0%, #f5f3ee 46%, #efebe3 100%)",
          color: "#17140f",
          fontFamily: "sans-serif",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 16, fontSize: 34, fontWeight: 700 }}>
          <svg width="56" height="56" viewBox="0 0 32 32">
            <rect width="32" height="32" rx="9" fill="#17140f" />
            <rect x="6.5" y="14.25" width="8" height="3.5" rx="1.75" fill="#fbfaf7" />
            <circle cx="21.25" cy="16" r="5.25" fill="#f2542d" />
          </svg>
          PatronWire
        </div>
        <div style={{ display: "flex", flexDirection: "column" }}>
          <div style={{ fontSize: 80, fontWeight: 700, letterSpacing: -3, lineHeight: 1.02, maxWidth: 1000 }}>See which brands sponsor creators like you</div>
          <div style={{ fontSize: 40, color: "#4a453d", marginTop: 18 }}>— and get alerted the day they start.</div>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 20 }}>
          <div style={{ display: "flex", flex: 1, height: 2, background: "rgba(23,20,15,.15)", position: "relative" }}>
            <div style={{ position: "absolute", left: 640, top: -5, width: 12, height: 12, borderRadius: 999, background: "#f2542d" }} />
          </div>
          <div style={{ fontSize: 26, color: "#7b756b" }}>Podcasts · newsletters · creator programs</div>
        </div>
      </div>
    ),
    size,
  );
}
