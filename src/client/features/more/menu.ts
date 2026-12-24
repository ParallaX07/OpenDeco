import {
  ArrowLeftRight,
  Ban,
  BellOff,
  CalendarClock,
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
  Pin,
  Plug,
  Radar,
  RadioTower,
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

// The More menu, grouped by task (our order, not the Deco app's; setting names are the app's).
// One tree, shared by the phone list and the desktop sidebar.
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
  // Why an unavailable item is not here, when the usual reason doesn't fit.
  note?: string;
  // The label this row sits under on its parent's page.
  section?: string;
  // Another name people search for: the Deco app's own menu for it.
  alias?: string;
};

const item = (
  id: string,
  title: string,
  icon: LucideIcon,
  status: MenuStatus,
  children?: MenuItem[],
  extra?: Pick<MenuItem, "note" | "section" | "alias">,
): MenuItem => ({ id, title, icon, status, children, ...extra });

// Sub-rows share one generic icon; the parent carries the identity.
const sub = (id: string, title: string, section?: string, alias?: string) =>
  item(id, title, Cog, "built", undefined, { section, alias });

export const moreMenu = {
  tiles: [
    item("monthly-report", "Monthly Report", ChartColumn, "built"),
    item("qos", "QoS", Gauge, "built"),
    item("eco-mode", "ECO Mode", Leaf, "built"),
    item("schedules", "Schedules", CalendarClock, "built"),
  ],
  wifi: [
    item("wifi-settings", "Wi-Fi Settings", Wifi, "built"),
    item("guest-network", "Guest Network", UserRound, "built"),
    item("iot-network", "IoT Network", CircuitBoard, "built"),
    item("wps", "WPS", Plug, "built"),
    item("network-optimization", "Network Optimization", Radar, "built"),
    item("fast-roaming", "Fast Roaming", ArrowLeftRight, "built"),
    item("beamforming", "Beamforming", RadioTower, "built"),
  ],
  internet: [
    item("internet-connection", "Internet Connection", Globe, "built", [
      sub("internet-ipv4", "IPv4"),
      sub("internet-ipv6", "IPv6"),
    ]),
    item("network-diagnostics", "Network Diagnostics", Stethoscope, "built"),
    item("connection-history", "Connection History", History, "built"),
  ],
  devices: [
    item("block-list", "Block List", Ban, "built"),
    item("device-isolation", "Device Isolation", ShieldOff, "built"),
    item("address-reservation", "Address Reservation", Pin, "built"),
  ],
  system: [
    item("system", "System", Server, "built"),
    item("led-control", "LED Control", Lightbulb, "built"),
    item("advanced", "Advanced", SlidersHorizontal, "built", [
      sub("port-forwarding", "Port Forwarding", "Port forwarding", "NAT Forwarding"),
      sub("upnp", "UPNP", "Port forwarding", "NAT Forwarding"),
      sub("sip-alg", "SIP ALG", "Port forwarding", "NAT Forwarding"),
      sub("lan-ip", "LAN IP", "Local network"),
      sub("dhcp-server", "DHCP Server", "Local network"),
      sub("ddns", "DDNS", "Internet"),
      sub("static-routing", "Static Routing", "Internet"),
      sub("wan-port", "WAN Port", "Internet"),
      sub("iptv-vlan", "IPTV/VLAN", "Internet"),
      sub("mac-clone", "MAC Clone", "Internet"),
    ]),
    item("about", "About", Info, "built"),
  ],
  unavailable: [
    item("deco-lab", "Deco Lab", FlaskConical, "unavailable", undefined, {
      note: "Needs TP-Link's cloud or newer Deco hardware.",
    }),
    item("vpn", "VPN", KeyRound, "coming"),
    item("connection-notifications", "Connection Notifications", BellOff, "unavailable"),
    item("managers", "Managers", UsersRound, "unavailable"),
    item("operation-mode", "Operation Mode", Cog, "unavailable", undefined, {
      note: "Changing it reboots the whole mesh. Use the Deco app.",
    }),
  ],
};

export const menuGroups: { id: keyof typeof moreMenu; label: string }[] = [
  { id: "tiles", label: "Shortcuts" },
  { id: "wifi", label: "Wi-Fi" },
  { id: "internet", label: "Internet" },
  { id: "devices", label: "Devices" },
  { id: "system", label: "System" },
  // Last and folded: nothing in it can be used.
  { id: "unavailable", label: "Not available" },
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

// "Search for a feature": every item whose title (or alias) matches, children listed flat so a deep hit
// is one tap away. A matching parent brings its children.
export function searchMenu(
  query: string,
  items: MenuItem[] = Object.values(moreMenu).flat(),
): MenuItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return flattenMenu(items);
  return items.flatMap((i) =>
    [i.title, i.alias].some((t) => t?.toLowerCase().includes(q))
      ? flattenMenu([i])
      : searchMenu(q, i.children ?? []),
  );
}
