import {
  Ban,
  BellOff,
  CircuitBoard,
  Cog,
  FlaskConical,
  Gauge,
  History,
  Globe,
  Info,
  KeyRound,
  Leaf,
  Lightbulb,
  Plug,
  Radar,
  Server,
  Stethoscope,
  ShieldOff,
  SlidersHorizontal,
  ChartColumn,
  UserRound,
  UsersRound,
  Wifi,
  type LucideIcon,
} from "lucide-react";

// The More menu in the Deco app's order (docs/parity.md). One tree, shared by
// the phone list, the tablet rail and the desktop sidebar.
//   built       a real screen exists
//   coming      planned; shows "coming"
//   unavailable not on the M4, won't do (cloud, account, risk): shows "not on this Deco"
export type MenuStatus = "built" | "coming" | "unavailable";

export type MenuItem = {
  id: string;
  title: string;
  icon: LucideIcon;
  status: MenuStatus;
  children?: MenuItem[];
};

const item = (
  id: string,
  title: string,
  icon: LucideIcon,
  status: MenuStatus,
  children?: MenuItem[],
): MenuItem => ({ id, title, icon, status, children });

// Sub-rows share one generic icon; the parent carries the identity.
const sub = (id: string, title: string, status: MenuStatus = "coming", children?: MenuItem[]) =>
  item(id, title, Cog, status, children);

export const moreMenu = {
  tiles: [
    item("deco-lab", "Deco Lab", FlaskConical, "coming"),
    item("monthly-report", "Monthly Report", ChartColumn, "coming"),
    item("eco-mode", "ECO Mode", Leaf, "coming"),
    item("qos", "QoS", Gauge, "coming"),
  ],
  group1: [
    item("wifi-settings", "Wi-Fi Settings", Wifi, "built"),
    item("guest-network", "Guest Network", UserRound, "built"),
    item("iot-network", "IoT Network", CircuitBoard, "coming"),
    item("wps", "WPS", Plug, "coming"),
    item("internet-connection", "Internet Connection", Globe, "built", [
      sub("internet-ipv4", "IPv4", "built"),
      sub("internet-ipv6", "IPv6", "built"),
    ]),
    item("block-list", "Block List", Ban, "built"),
    item("device-isolation", "Device Isolation", ShieldOff, "coming"),
    item("network-optimization", "Network Optimization", Radar, "coming"),
    item("network-diagnostics", "Network Diagnostics", Stethoscope, "built"),
    // Slot for the Connection History screen (its own block).
    item("connection-history", "Connection History", History, "coming"),
    item("vpn", "VPN", KeyRound, "coming"),
    item("advanced", "Advanced", SlidersHorizontal, "built", [
      sub("operation-mode", "Operation Mode"),
      sub("wan-port", "WAN Port", "built"),
      sub("static-routing", "Static Routing", "built"),
      sub("iptv-vlan", "IPTV/VLAN", "built"),
      sub("mac-clone", "MAC Clone", "built"),
      sub("ddns", "DDNS", "built"),
      sub("lan-ip", "LAN IP", "built"),
      sub("dhcp-server", "DHCP Server", "built"),
      sub("address-reservation", "Address Reservation", "built"),
      sub("fast-roaming", "Fast Roaming", "built"),
      sub("beamforming", "Beamforming", "built"),
      sub("nat-forwarding", "NAT Forwarding", "built", [
        sub("port-forwarding", "Port Forwarding", "built"),
        sub("sip-alg", "SIP ALG", "built"),
        sub("upnp", "UPNP", "built"),
      ]),
    ]),
  ],
  group2: [
    item("connection-notifications", "Connection Notifications", BellOff, "unavailable"),
    item("managers", "Managers", UsersRound, "unavailable"),
    item("led-control", "LED Control", Lightbulb, "coming"),
    item("system", "System", Server, "coming"),
    // Ours, not the app's.
    item("about", "About", Info, "built"),
  ],
};

export const menuGroups: { id: keyof typeof moreMenu; label: string }[] = [
  { id: "tiles", label: "Shortcuts" },
  { id: "group1", label: "Network" },
  { id: "group2", label: "Panel and system" },
];

export function flattenMenu(items: MenuItem[] = Object.values(moreMenu).flat()): MenuItem[] {
  return items.flatMap((i) => [i, ...flattenMenu(i.children ?? [])]);
}

export function findMenuItem(id: string): MenuItem | undefined {
  return flattenMenu().find((i) => i.id === id);
}

// The path of titles from the top level, for the sub-page title ("Advanced").
export function parentOf(id: string): MenuItem | undefined {
  return flattenMenu().find((i) => i.children?.some((c) => c.id === id));
}

export const statusLabel = (s: MenuStatus): string | null =>
  s === "coming" ? "coming" : s === "unavailable" ? "not on this Deco" : null;

// "Search for a feature": case-insensitive title match; a parent stays when a
// child matches, so the path to the hit shows.
export function filterMenu(items: MenuItem[], query: string): MenuItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return items;
  return items.flatMap((i) => {
    const kids = filterMenu(i.children ?? [], q);
    if (i.title.toLowerCase().includes(q)) return [{ ...i, children: i.children }];
    return kids.length ? [{ ...i, children: kids }] : [];
  });
}
