// Live scripts must call the feature services (portForwarding.ts, staticRoutes.ts), never build
// raw write specs: the services run these guards, and these functions are the only place the
// rules live. Both are exported so a script can also pre-check a request.
//
// Server-side checks for Port Forwarding and Static Routing, run before anything is sent. Pure: the
// service gathers the inputs. Nothing here relaxes the shared schema (which has already checked the
// shapes); these need the Deco's own state (LAN subnet, nodes, the panel host).

import { ipv4ToInt, maskPrefix } from "../../../shared/ipv4.ts";
import {
  parsePorts,
  type PfFields,
  type PortRange,
} from "../../../shared/schemas/portForwarding.ts";
import {
  isPrivateDestination,
  ROUTE_CONFIRM,
  type RouteFields,
} from "../../../shared/schemas/staticRoutes.ts";

export type Refusal = { reason: string; message: string };
const no = (reason: string, message: string): Refusal => ({ reason, message });

type Lan = { ip: string; mask: string };

// The Deco's own control ports (TMP over SSH on 20001, TDP/TMP on 20002). A rule on one of them
// would shadow or expose the Deco's control channel. Its web and SSH ports (22, 80, 443) are the
// Deco's own addresses, which no rule may target at all (decoIps below).
export const DECO_CONTROL_PORTS: readonly number[] = [20001, 20002];

// ceiling: external ports 67, 68, 546 and 547 are refused for every protocol (simpler than UDP only).
// A rule on them would DNAT the Deco's own WAN DHCP and DHCPv6 replies to a LAN host and could
// drop the internet link. Revisit only if a user needs one of them and the live run shows the
// Deco keeps its lease.
export const DHCP_CLIENT_PORTS: readonly number[] = [67, 68, 546, 547];

const overlaps = (a: PortRange, b: PortRange) => a.from <= b.to && b.from <= a.to;
const includes = (r: PortRange, port: number) => r.from <= port && port <= r.to;

export type PfGuardInput = {
  fields: PfFields;
  // Editing: the rule's own entry is not a conflict.
  selfId?: string;
  lan: Lan | null;
  // Every address that is the Deco's own: nodes, the LAN IP, the gateways.
  decoIps: ReadonlySet<string>;
  // The machine running the panel and the port the panel listens on.
  hostIps: ReadonlySet<string>;
  panelPort: number;
  existing: readonly { id: string; protocol: string; external: PortRange | null }[];
  // Adding: the list's size and its maximum.
  addTo?: { count: number; max: number };
};

// Why this rule must not be sent (null: it may be).
export function checkPortForward(i: PfGuardInput): Refusal | null {
  const f = i.fields;
  const ext = parsePorts(f.externalPort);
  const int = f.internalPort === "" ? ext : parsePorts(f.internalPort);
  if (!ext || !int) return no("bad_port", "Enter valid ports.");
  if (!i.lan) return no("no_lan", "The Deco's LAN address could not be read.");
  const ip = ipv4ToInt(f.internalIp);
  const lan = ipv4ToInt(i.lan.ip);
  const mask = ipv4ToInt(i.lan.mask);
  if (ip === null) return no("bad_ip", "That is not an IPv4 address.");
  if (lan === null || mask === null)
    return no("no_lan", "The Deco's LAN address could not be read.");
  if ((ip & mask) >>> 0 !== (lan & mask) >>> 0) {
    return no("outside_lan", "That address is outside the Deco's network.");
  }
  if (ip === (ip & mask) >>> 0) return no("bad_ip", "That is the network address.");
  if (ip === (ip | ~mask) >>> 0) return no("bad_ip", "That is the broadcast address.");
  if (i.decoIps.has(f.internalIp)) {
    return no("deco_node", "That address belongs to a Deco: its own ports are never forwarded.");
  }
  if (i.hostIps.has(f.internalIp) && includes(int, i.panelPort)) {
    return no(
      "panel_port",
      `Port ${i.panelPort} is the panel's own: forwarding it would put the panel on the internet.`,
    );
  }
  const reserved = DHCP_CLIENT_PORTS.find((p) => includes(ext, p));
  if (reserved !== undefined) {
    return no(
      "dhcp_port",
      `External port ${reserved} is used by the Deco's own internet connection.`,
    );
  }
  const control = DECO_CONTROL_PORTS.find((p) => includes(ext, p));
  if (control !== undefined) {
    return no("deco_port", `External port ${control} is used by the Deco's own control service.`);
  }
  // `all` (TCP and UDP) overlaps both.
  const clash = i.existing.find(
    (r) =>
      r.id !== i.selfId &&
      r.external !== null &&
      overlaps(r.external, ext) &&
      (r.protocol === "all" || f.protocol === "all" || r.protocol === f.protocol),
  );
  if (clash) return no("port_used", "Another rule already uses that external port.");
  if (i.addTo && i.addTo.count >= i.addTo.max) return no("list_full", "The rule list is full.");
  return null;
}

export const MIN_ROUTE_PREFIX = 8;

export type RouteGuardInput = {
  fields: RouteFields;
  // The word the user typed; needed for a destination outside private space.
  confirm?: string;
  selfId?: string;
  lan: Lan | null;
  // 0x4298; null when it could not be read.
  system: readonly { ip: string; mask: string }[] | null;
  existing: readonly { id: string; name: string; ip: string; mask: string }[];
  // Every address of the WAN side (the WAN IP, its gateway, the DNS servers). null when the reads
  // that give them failed: the route is then refused (fail closed).
  wanAddrs: readonly string[] | null;
  // The Deco's own addresses (nodes, LAN IP, gateways) and the panel host's addresses.
  decoIps: ReadonlySet<string>;
  hostIps: ReadonlySet<string>;
  addTo?: { count: number; max: number | null };
};

const range = (ip: number, mask: number) => ({
  first: (ip & mask) >>> 0,
  last: (ip | ~mask) >>> 0,
});

// Why this route must not be sent (null: it may be).
export function checkStaticRoute(i: RouteGuardInput): Refusal | null {
  const f = i.fields;
  const ip = ipv4ToInt(f.ip);
  const mask = ipv4ToInt(f.mask);
  const gateway = ipv4ToInt(f.gateway);
  if (ip === null || mask === null || gateway === null)
    return no("bad_ip", "Enter valid addresses.");
  if (mask === 0) return no("default_route", "A default route (0.0.0.0/0) is never added.");
  if ((ip & mask) >>> 0 !== ip) {
    return no("not_network", "The destination must be a network address for this mask.");
  }
  // ceiling: nothing shorter than /8 is routed. A static route is longest-prefix: a wide one would
  // swallow most of the internet's addresses (or a provider's whole block) and cut the link or
  // the DNS. Revisit if a user needs a wider route and the live run shows the Deco's own
  // routes still win.
  const prefix = maskPrefix(mask);
  if (prefix === null || prefix < MIN_ROUTE_PREFIX) {
    return no("too_broad", `A route must be /${MIN_ROUTE_PREFIX} or narrower.`);
  }
  const top = ip >>> 24;
  if (top === 0 || top === 127 || top >= 224) {
    return no("bad_ip", "That destination is not a routable unicast network.");
  }
  if (!i.lan) return no("no_lan", "The Deco's LAN address could not be read.");
  const lanIp = ipv4ToInt(i.lan.ip);
  const lanMask = ipv4ToInt(i.lan.mask);
  if (lanIp === null || lanMask === null)
    return no("no_lan", "The Deco's LAN address could not be read.");
  const dest = range(ip, mask);
  if (i.wanAddrs === null || i.wanAddrs.length === 0) {
    return no("wan_unknown", "The Deco's internet addresses could not be read.");
  }
  if (i.system === null) {
    return no("system_unknown", "The Deco's own routes could not be read.");
  }
  for (const a of i.wanAddrs) {
    const n = ipv4ToInt(a);
    if (n !== null && n >= dest.first && n <= dest.last) {
      return no("covers_wan", "That network includes the Deco's internet address, gateway or DNS.");
    }
  }
  const lan = range(lanIp, lanMask);
  if (dest.first <= lan.last && lan.first <= dest.last) {
    return no("overlaps_lan", "That network overlaps the home network.");
  }
  // The Deco's own routes (the WAN link and its gateway). The default route is not an overlap.
  // The system list also mirrors every static route (seen on the M4, job 72, 2026-12-21): those
  // are not the Deco's own, and an edit would otherwise overlap itself. Duplicates are checked
  // against the static list below.
  const isStatic = (r: { ip: string; mask: string }) =>
    i.existing.some((e) => e.ip === r.ip && e.mask === r.mask);
  for (const r of i.system) {
    if (isStatic(r)) continue;
    const rIp = ipv4ToInt(r.ip);
    const rMask = ipv4ToInt(r.mask);
    if (rIp === null || rMask === null || rMask === 0) continue;
    const sys = range(rIp, rMask);
    if (dest.first <= sys.last && sys.first <= dest.last) {
      return no("overlaps_system", "That network overlaps one of the Deco's own routes.");
    }
  }
  if (i.decoIps.has(f.gateway)) {
    return no("gateway_is_deco", "The gateway must be another device, not a Deco.");
  }
  if (i.hostIps.has(f.gateway)) {
    return no("gateway_is_panel_host", "The gateway must not be the machine running the panel.");
  }
  if (gateway >>> 0 === lanIp) {
    return no("gateway_is_deco", "The gateway must be another device, not the Deco itself.");
  }
  if ((gateway & lanMask) >>> 0 !== lan.first || gateway === lan.first || gateway === lan.last) {
    return no("gateway_outside_lan", "The gateway must be an address on the home network.");
  }
  const others = i.existing.filter((r) => r.id !== i.selfId);
  if (others.some((r) => r.ip === f.ip && r.mask === f.mask)) {
    return no("duplicate", "A route to that network already exists.");
  }
  if (others.some((r) => r.name === f.name)) {
    return no("duplicate_name", "A route with that name already exists.");
  }
  if (i.addTo && i.addTo.max !== null && i.addTo.count >= i.addTo.max) {
    return no("list_full", "The route list is full.");
  }
  // Last, so the word is only asked for a route that could otherwise be sent.
  if (!isPrivateDestination(f.ip, f.mask) && i.confirm !== ROUTE_CONFIRM) {
    return no(
      "unconfirmed",
      `That destination is on the internet: type the confirmation word "${ROUTE_CONFIRM}".`,
    );
  }
  return null;
}
