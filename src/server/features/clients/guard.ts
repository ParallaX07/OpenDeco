// The block guard and the reservation checks. Pure functions over what the
// router and the OS report; the service gathers the inputs.
//
// ceiling: the requesting device is matched by its socket IP against the
// online client list (the same way as `isMe`). A request whose address is
// unreadable, or matches no online client, is not loopback and is not one of
// the panel host's own addresses (IPv6, a VPN, another VLAN, a stale lease)
// cannot be told from the device it would cut off, so every block and every
// reservation change is refused instead of guessing.

import { networkInterfaces } from "node:os";
import { intToIpv4, ipv4ToInt } from "../../../shared/ipv4.ts";
import { macKey } from "../../../shared/mac.ts";
import type { GuardReason } from "../../../shared/schemas/clients.ts";

export type HostSource = () => Identity;
export type Identity = { macs: ReadonlySet<string>; ips: ReadonlySet<string> };

// The machine running the panel: every MAC (as macKey) and IPv4 address of its
// interfaces. With `network_mode: host` these are the host's own.
export function localHostIdentity(): Identity {
  const macs = new Set<string>();
  const ips = new Set<string>();
  for (const list of Object.values(networkInterfaces())) {
    for (const i of list ?? []) {
      const key = macKey(i.mac);
      if (key !== "" && !/^0+$/.test(key)) macs.add(key);
      if (i.family === "IPv4") ips.add(i.address);
    }
  }
  return { macs, ips };
}

export type GuardContext = {
  // The request's socket address; undefined when it could not be read.
  requesterIp: string | undefined;
  // The online client at `requesterIp`, if any.
  requesterMac: string | undefined;
  host: Identity;
  // The panel host has an address inside the Deco's LAN subnet. False when the
  // LAN could not be read: the host cannot then be ruled out either.
  hostOnLan: boolean;
  // Deco units: DEVICE_LIST_GET MACs (macKey) and IPs.
  nodes: Identity;
  // The main Deco's LAN address and WAN gateway. `known` is false when the
  // upstream could not be read: then nothing is blockable.
  gateways: ReadonlySet<string>;
  gatewaysKnown: boolean;
};

export type Refusal = { reason: GuardReason; message: string };
const no = (reason: GuardReason, message: string): Refusal => ({ reason, message });

const isLoopback = (ip: string) => ip.startsWith("127.") || ip === "::1";

// True when `ip` is an address inside the subnet of `lan`.
export function inSubnet(ip: string, lan: { ip: string; mask: string }): boolean {
  const a = ipv4ToInt(ip);
  const l = ipv4ToInt(lan.ip);
  const m = ipv4ToInt(lan.mask);
  return a !== null && l !== null && m !== null && (a & m) >>> 0 === (l & m) >>> 0;
}

export const hostIsOnLan = (host: Identity, lan: { ip: string; mask: string } | null) =>
  lan !== null && [...host.ips].some((ip) => inSubnet(ip, lan));

// The requester is known when it is loopback (the panel's own browser), one of
// the host's addresses, or an online client's address.
function requesterProblem(ctx: GuardContext, what: string): Refusal | null {
  const ip = ctx.requesterIp;
  if (ip === undefined || !(isLoopback(ip) || ctx.host.ips.has(ip) || ctx.requesterMac)) {
    // Name the address so a mismatch (VPN, stale Deco lease) can be spotted.
    const from = ip === undefined ? "an unreadable address" : ip;
    return no(
      "requester_unknown",
      `Could not match this browser's address (${from}) to an online client, so ${what}.`,
    );
  }
  if (!ctx.hostOnLan) {
    return no(
      "panel_host",
      `Could not find this panel's own address on the Deco's network, so ${what}.`,
    );
  }
  return null;
}

// `protected`: the user marked it so in this panel (device_meta).
type Target = { mac: string; ip: string | null; protected: boolean };

// Why this client must not be blocked (null: it may be).
export function blockGuard(t: Target, ctx: GuardContext): Refusal | null {
  const key = macKey(t.mac);
  const problem = requesterProblem(ctx, "nothing is blocked");
  if (problem) return problem;
  if (t.protected) return no("protected", "This device is marked protected in the panel.");
  if ((t.ip && t.ip === ctx.requesterIp) || key === ctx.requesterMac) {
    return no("self", "This is the device you are using. Blocking it would cut you off.");
  }
  if (ctx.host.macs.has(key) || (t.ip && ctx.host.ips.has(t.ip))) {
    return no("panel_host", "This is the device running Deco Panel.");
  }
  if (ctx.nodes.macs.has(key) || (t.ip && ctx.nodes.ips.has(t.ip))) {
    return no("deco_node", "This is a Deco unit.");
  }
  if (!ctx.gatewaysKnown) {
    return no("gateway", "The Deco's upstream address could not be read, so nothing is blocked.");
  }
  if (t.ip && ctx.gateways.has(t.ip)) {
    return no("gateway", "This is the main Deco's own or upstream address.");
  }
  return null;
}

// The same devices are refused for every other client setting and for removal: the panel host,
// this device, Deco units and the gateway (and everything while they cannot be told apart).
const CHANGE_WORDS: Partial<Record<GuardReason, string>> = {
  self: "This is the device you are using: its settings are not changed from here.",
  panel_host: "This is the device running Deco Panel.",
  deco_node: "This is a Deco unit.",
  gateway: "This is, or cannot be ruled out as, the main Deco's own or upstream address.",
};
export function changeGuard(
  t: { mac: string; ip: string | null },
  ctx: GuardContext,
): Refusal | null {
  const problem = requesterProblem(ctx, "nothing is changed");
  if (problem) return problem;
  const why = blockGuard({ ...t, protected: false }, ctx);
  return why && no(why.reason, CHANGE_WORDS[why.reason] ?? why.message);
}

// A reservation whose loss could drop the panel, this device or a Deco off
// the LAN at the next lease renewal: not editable or removable here.
export function reservationGuard(
  r: { mac: string; ip: string },
  ctx: GuardContext,
): Refusal | null {
  const key = macKey(r.mac);
  const problem = requesterProblem(ctx, "reservations are locked");
  if (problem) return problem;
  if (r.ip === ctx.requesterIp || key === ctx.requesterMac) {
    return no(
      "self",
      "This is the device you are using. Changing its reservation could cut you off.",
    );
  }
  if (ctx.host.macs.has(key) || ctx.host.ips.has(r.ip)) {
    return no("panel_host", "This is the device running Deco Panel.");
  }
  if (ctx.nodes.macs.has(key) || ctx.nodes.ips.has(r.ip) || ctx.gateways.has(r.ip)) {
    return no("deco_node", "This is a Deco unit or the main Deco's address.");
  }
  return null;
}

// A new reservation. A Deco unit's MAC or address never; the panel host and
// this device only at the address they hold now (`currentIp`, null if it has
// none), since any other address moves them at the next lease renewal.
export function addReservationGuard(
  r: { mac: string; ip: string },
  currentIp: string | null,
  ctx: GuardContext,
): Refusal | null {
  const key = macKey(r.mac);
  const problem = requesterProblem(ctx, "reservations are locked");
  if (problem) return problem;
  if (ctx.nodes.macs.has(key) || ctx.nodes.ips.has(r.ip) || ctx.gateways.has(r.ip)) {
    return no("deco_node", "This is a Deco unit or the main Deco's address.");
  }
  const mine =
    key === ctx.requesterMac ||
    ctx.host.macs.has(key) ||
    (currentIp !== null && (currentIp === ctx.requesterIp || ctx.host.ips.has(currentIp)));
  if (mine && r.ip !== currentIp) {
    return no(
      "self",
      "This is the device you are using or the one running Deco Panel: it can only keep its current address.",
    );
  }
  return null;
}

export type IpCheck = {
  ip: string;
  // The reservation's own MAC (macKey): its current entry is not a conflict.
  mac: string;
  lan: { ip: string; mask: string };
  // The DHCP pool (start_ip..end_ip); null when it could not be read.
  pool: { start: string; end: string } | null;
  reserved: readonly { mac: string; ip: string }[];
  // Online clients (mac, ip) that hold an address now.
  inUse: readonly { mac: string; ip: string }[];
  // CLIENT_LEASE_GET; null when it could not be read.
  leases: readonly { mac: string; ip: string }[] | null;
  // Every address that is the Deco's own: nodes, LAN IP, gateway.
  decoIps: ReadonlySet<string>;
};

// Why `ip` cannot be reserved (null: it can).
export function checkReservationIp(c: IpCheck): string | null {
  const ip = ipv4ToInt(c.ip);
  const lan = ipv4ToInt(c.lan.ip);
  const mask = ipv4ToInt(c.lan.mask);
  if (ip === null) return "That is not an IPv4 address.";
  if (lan === null || mask === null) return "The Deco's LAN address could not be read.";
  const norm = intToIpv4(ip);
  if ((ip & mask) >>> 0 !== (lan & mask) >>> 0)
    return "That address is outside the Deco's network.";
  if (ip === (ip & mask) >>> 0) return "That is the network address.";
  if (ip === (ip | ~mask) >>> 0) return "That is the broadcast address.";
  const start = c.pool ? ipv4ToInt(c.pool.start) : null;
  const end = c.pool ? ipv4ToInt(c.pool.end) : null;
  if (start === null || end === null) return "The Deco's DHCP range could not be read.";
  if (ip < start || ip > end) return "That address is outside the Deco's DHCP range.";
  if (c.decoIps.has(norm)) return "That address belongs to a Deco.";
  if (c.reserved.some((r) => r.ip === norm && macKey(r.mac) !== c.mac)) {
    return "That address is already reserved for another device.";
  }
  if (c.inUse.some((u) => u.ip === norm && macKey(u.mac) !== c.mac)) {
    return "Another device is using that address right now.";
  }
  if (c.leases === null) return "The Deco's address leases could not be read.";
  if (c.leases.some((l) => l.ip === norm && macKey(l.mac) !== c.mac)) {
    return "That address is leased to another device.";
  }
  return null;
}
