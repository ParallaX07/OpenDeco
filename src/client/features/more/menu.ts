import {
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
  // Why an unavailable item is not here, when the usual reason doesn't fit.
  note?: string;
};

const item = (
  id: string,
  title: string,
  icon: LucideIcon,
  status: MenuStatus,
  children?: MenuItem[],
  extra?: Pick<MenuItem, "note">,
): MenuItem => ({ id, title, icon, status, children, ...extra });

// Sub-rows share one generic icon; the parent carries the identity.
const sub = (id: string, title: string, status: MenuStatus = "coming", children?: MenuItem[]) =>
  item(id, title, Cog, status, children);

export const moreMenu = {
  tiles: [
    item("deco-lab", "Deco Lab", FlaskConical, "unavailable", undefined, {
      note: "Its cards need TP-Link's cloud, newer Deco hardware or the VPN Client, which this panel doesn't have.",
    }),
    item("monthly-report", "Monthly Report", ChartColumn, "built"),
    item("eco-mode", "ECO Mode", Leaf, "built"),
    item("qos", "QoS", Gauge, "built"),
  ],
  group1: [
    item("wifi-settings", "Wi-Fi Settings", Wifi, "built"),
    item("guest-network", "Guest Network", UserRound, "built"),
    item("iot-network", "IoT Network", CircuitBoard, "built"),
    item("wps", "WPS", Plug, "built"),
    item("internet-connection", "Internet Connection", Globe, "built", [
      sub("internet-ipv4", "IPv4", "built"),
      sub("internet-ipv6", "IPv6", "built"),
    ]),
    item("block-list", "Block List", Ban, "built"),
    item("device-isolation", "Device Isolation", ShieldOff, "built"),
    item("network-optimization", "Network Optimization", Radar, "built"),
    item("network-diagnostics", "Network Diagnostics", Stethoscope, "built"),
    item("connection-history", "Connection History", History, "built"),
    item("vpn", "VPN", KeyRound, "coming"),
    item("advanced", "Advanced", SlidersHorizontal, "built", [
      item("operation-mode", "Operation Mode", Cog, "unavailable", undefined, {
        note: "Changing it reboots the whole mesh, so this panel never does. Use the Deco app.",
      }),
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
    item("led-control", "LED Control", Lightbulb, "built"),
    item("system", "System", Server, "built"),
    // Ours, not the app's.
    item("schedules", "Schedules", CalendarClock, "built"),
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
