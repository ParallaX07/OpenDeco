import type { WriteArea } from "@shared/writeAreas";
import { Info } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";

// What each write area is called in the app's menus. Typed by the areas the server accepts, so a
// note can never suggest one that would stop the panel from starting.
export const AREA_LABEL: Record<WriteArea, string> = {
  qos: "QoS",
  report: "Monthly Report",
  clients: "Clients",
  reservations: "Address Reservation",
  wifi: "Wi-Fi",
  eco: "ECO Mode",
  wps: "WPS",
  wan: "IPv4",
  ipv6: "IPv6",
  "ipv6-firewall": "IPv6 Firewall",
  "mac-clone": "MAC Clone",
  "wan-port": "WAN Port",
  iptv: "IPTV/VLAN",
  nat: "NAT Forwarding",
  ddns: "DDNS",
  routes: "Static Routing",
  lan: "LAN IP and DHCP Server",
  led: "LED Control",
  nodes: "Location",
  reboot: "Reboot",
  "reboot-schedule": "Reboot Schedule",
  optimization: "Network Optimization",
};

export const writesOffText = (area: WriteArea): string => `Writes for ${AREA_LABEL[area]} are off.`;

// Sits right above the first control it disables, so the reason is in view.
// Shown only while the area is off (a steady state: it does not appear and
// vanish as the user works).
export function WritesOffNote({ area, show }: { area: WriteArea; show: boolean }) {
  if (!show) return null;
  return (
    <Alert
      role="note"
      className="rounded-xl border-0 bg-brand-tonal text-brand-ink"
      data-testid="writes-off-note"
    >
      <Info aria-hidden />
      <AlertTitle>{writesOffText(area)}</AlertTitle>
      <AlertDescription className="text-[13px] text-brand-ink/80">
        Add <code className="rounded bg-surface/60 px-1">{area}</code> to DECO_WRITES to switch them
        on; until then this is read-only.
      </AlertDescription>
    </Alert>
  );
}
