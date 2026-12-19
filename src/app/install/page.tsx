import type { Metadata } from "next";
import { InstallGuide } from "@/components/push/InstallGuide";

/** Static: no database, no cookies. The live parts (is this device on?) run in the browser. */
export const dynamic = "force-static";

export const metadata: Metadata = {
  title: "Get sponsorship alerts on your phone",
  description: "Add PatronWire to your iPhone, Android or computer and turn on notifications: hear the day a brand starts paying creators in your niche.",
  alternates: { canonical: "/install" },
};

export default function InstallPage() {
  return <InstallGuide />;
}
