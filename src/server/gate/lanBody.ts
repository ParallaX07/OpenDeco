// The bodies of the two LAN writes, checked by the gate as whole templates
// (docs/protocol/lan.md sections 6 and 8). Both are app-derived (3.10.795). 2026-12-21 on the test M4:
// `dhcp` was written with a change (Primary DNS) and restored; a pool change (`dhcp-pool`) and
// `lan-ip` have not been sent with a change (jobs 77-81, docs/capabilities.md). Pure.
//   DHCP_SET 0x4214   {start_ip, end_ip, dns1, dns2, gateway, ip_amount_in_use}   (read-modify-write;
//                     no lease_time on the M4: it is never added)
//   LAN_IP_SET 0x4212 {lan_ip: {ip, mask}}
// SMART_DHCP_SET 0x4093 is not a registry write at all (2026-12-21).

import { ipv4ToInt } from "../../shared/ipv4.ts";
import { deviceListResultSchema } from "../../shared/schemas/deviceList.ts";
import {
  DHCP_MIN_SPAN,
  LAN_MASKS,
  dhcpRangeProblems,
  dnsProblem,
  inNetwork,
  isCanonicalIpv4,
  lanIpProblem,
  networksOverlap,
} from "../../shared/lanRules.ts";
import { dhcpReadSchema } from "../../shared/schemas/dhcp.ts";
import {
  ipv4ResultSchema,
  lanIpResultSchema,
  reservationListResultSchema,
} from "../../shared/schemas/routerReads.ts";
import type { Grade } from "../deco/registry.ts";

export type LanShape = "dhcp" | "dhcp-pool" | "lan-ip";
export const LAN_SHAPE_GRADES: Readonly<Record<LanShape, Grade>> = {
  dhcp: "m4-verified",
  // ceiling: no pool change (start_ip, end_ip or gateway) has been sent live; only Primary DNS was
  // (job 79, 2026-12-21). The panel refuses one as unverified. Revisit after a live pool change
  // with the user present and a read-back of the leases and reservations.
  "dhcp-pool": "inferred",
  // ceiling: only a same-value write-back was sent live (job 81, 2026-12-21); a changed LAN IP is
  // unseen on any Deco, so the panel refuses it (2026-12-21). Revisit after a live change
  // with a read-back of the pool, reservations, forwards and routes.
  "lan-ip": "inferred",
};

export type LanClass = { kind: "ok"; shapes: LanShape[] } | { kind: "refused"; why: string };

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);
const refused = (why: string): LanClass => ({ kind: "refused", why });
const exactly = (o: Obj, keys: readonly string[]) =>
  Object.keys(o).length === keys.length && keys.every((k) => Object.hasOwn(o, k));

export const DHCP_KEYS = [
  "start_ip",
  "end_ip",
  "dns1",
  "dns2",
  "gateway",
  "ip_amount_in_use",
] as const;

export function classifyDhcpParams(params: unknown): LanClass {
  if (!isObj(params) || !exactly(params, DHCP_KEYS)) {
    return refused(`only {${DHCP_KEYS.join(", ")}} may be sent (no lease_time)`);
  }
  const text = (k: string) => (typeof params[k] === "string" ? (params[k] as string) : null);
  const [start, end, dns1, dns2, gateway] = ["start_ip", "end_ip", "dns1", "dns2", "gateway"].map(
    text,
  );
  if (start === null || end === null || dns1 === null || dns2 === null || gateway === null) {
    return refused("every address is text");
  }
  const inUse = params.ip_amount_in_use;
  if (typeof inUse !== "number" || !Number.isInteger(inUse) || inUse < 0) {
    return refused("ip_amount_in_use is the read's whole number");
  }
  if (!isCanonicalIpv4(start) || !isCanonicalIpv4(end) || !isCanonicalIpv4(gateway)) {
    return refused("start_ip, end_ip and gateway are IPv4 addresses");
  }
  const bad = dnsProblem(dns1) ?? dnsProblem(dns2);
  if (bad) return refused(`dns refused: ${bad}`);
  if (dns1 === "" && dns2 !== "") return refused("dns2 is set while dns1 is empty");
  const s = ipv4ToInt(start)!;
  const e = ipv4ToInt(end)!;
  if (e < s || e - s < DHCP_MIN_SPAN) return refused("the pool is smaller than the app allows");
  return { kind: "ok", shapes: ["dhcp"] };
}

export function classifyLanIpParams(params: unknown): LanClass {
  if (!isObj(params) || !exactly(params, ["lan_ip"]) || !isObj(params.lan_ip)) {
    return refused("only {lan_ip: {ip, mask}} may be sent");
  }
  const lan = params.lan_ip;
  if (!exactly(lan, ["ip", "mask"]) || typeof lan.ip !== "string" || typeof lan.mask !== "string") {
    return refused("lan_ip is exactly {ip, mask}, both text");
  }
  if (!(LAN_MASKS as readonly string[]).includes(lan.mask)) {
    return refused("the mask is not one of the app's offered masks");
  }
  const why = lanIpProblem(lan.ip, lan.mask);
  return why ? refused(`lan_ip refused: ${why}`) : { kind: "ok", shapes: ["lan-ip"] };
}

// An IPv4 address of the panel host, with its network and the interface it is on.
export type HostNet = { name: string; ip: string; mask: string };

// Why a LAN address change must not be sent given the panel host's own networks, or null. A change
// of address or mask moves every device, and the panel needs to reach the Deco at the new address
// (for the read-back, the check and the revert): the host must already hold an address inside the
// new network on the interface facing the Deco (in addition to its current one), and the new
// network must not overlap any other network of the host (docker0 172.17/16, other bridges, a VPN).
export function lanHostProblem(
  next: { ip: string; mask: string },
  current: { ip: string; mask: string },
  nets: readonly HostNet[] | null,
): string | null {
  if (next.ip === current.ip && next.mask === current.mask) return null; // a write-back
  if (!nets) return "this computer's own network addresses could not be read";
  const facing = new Set(nets.filter((n) => inNetwork(n.ip, current)).map((n) => n.name));
  if (facing.size === 0) return "this computer has no address on the Deco's network";
  const clash = nets.find((n) => !facing.has(n.name) && networksOverlap(n, next));
  if (clash) {
    return `the new network overlaps ${clash.name} (${clash.ip}) on this computer`;
  }
  if (!nets.some((n) => facing.has(n.name) && inNetwork(n.ip, next))) {
    return "this computer has no address in the new network on the interface facing the Deco: add a second address there first, or the panel cannot reach the Deco to check or revert the change";
  }
  return null;
}

const WAN_OVERLAP = "the new network overlaps the internet-side network";

// Every network rule of a LAN change that needs more than the host: the offered mask and private
// block (classifier), the WAN side, and the host (above). Null: it may be sent.
export function lanNetworkProblem(
  next: { ip: string; mask: string },
  current: { ip: string; mask: string },
  ctx: {
    wanAddrs: readonly string[];
    wanNet: { ip: string; mask: string } | null;
    nets: readonly HostNet[] | null;
  },
): string | null {
  if (next.ip === current.ip && next.mask === current.mask) return null;
  const why = lanIpProblem(next.ip, next.mask, ctx.wanAddrs);
  if (why) return why;
  if (!ctx.wanNet) return "the internet-side network could not be read";
  if (networksOverlap(next, ctx.wanNet)) return `${WAN_OVERLAP} (${ctx.wanNet.ip})`;
  return lanHostProblem(next, current, ctx.nets);
}

// What a DHCP pool change must not move, by side. Address Reservations stay inside the pool. This
// computer and every Deco unit stay on the side of the pool they are on now: inside the current pool
// = a lease, it would be stranded outside the new one; outside = set by hand, a pool growing over it
// would hand it to another client. The Deco's own LAN address is always outside and not listed.
export type KeepItem = { ip: string; why: string; side: "inside" | "outside" };
export function keepList(f: {
  reservations: readonly string[];
  hostIps: readonly string[];
  nodeIps: readonly string[];
  lanIp: string;
  pool: { start: string; end: string };
}): KeepItem[] {
  const s = ipv4ToInt(f.pool.start);
  const e = ipv4ToInt(f.pool.end);
  const sideOf = (ip: string): "inside" | "outside" => {
    const n = ipv4ToInt(ip);
    return n !== null && s !== null && e !== null && n >= s && n <= e ? "inside" : "outside";
  };
  const seen = new Set<string>([f.lanIp]);
  const out: KeepItem[] = [];
  const add = (ip: string, why: string, side: "inside" | "outside") => {
    if (seen.has(ip)) return;
    seen.add(ip);
    out.push({ ip, why, side });
  };
  for (const ip of f.reservations) add(ip, "Address Reservation", "inside");
  for (const ip of f.hostIps) add(ip, "this computer", sideOf(ip));
  for (const ip of f.nodeIps) add(ip, "Deco unit", sideOf(ip));
  return out;
}

// Against the Deco's own fresh reads (the job's snapshots) and this computer's networks: nothing the
// Deco itself would reject or that would knock devices off. An undo is not held to these (the old
// state may not meet them). Fails closed when a read or the host's networks are missing.
export function checkLanState(
  write: "DHCP_SET" | "LAN_IP_SET",
  params: unknown,
  reads: {
    dhcp?: unknown;
    lan?: unknown;
    reservations?: unknown;
    devices?: unknown;
    ipv4?: unknown;
  },
  nets: readonly HostNet[] | null = null,
): { ok: true } | { ok: false; why: string } {
  const lan = lanIpResultSchema.safeParse(reads.lan);
  const resv = reservationListResultSchema.safeParse(reads.reservations);
  if (!lan.success || !resv.success) {
    return { ok: false, why: "the LAN address or the reservation list could not be read" };
  }
  const reserved = resv.data.reservation_list.map((r) => r.ip);
  if (write === "DHCP_SET") {
    const dhcp = dhcpReadSchema.safeParse(reads.dhcp);
    const nodes = deviceListResultSchema.safeParse(reads.devices);
    const p = params as Obj;
    if (!dhcp.success) return { ok: false, why: "the DHCP settings could not be read" };
    if (!nodes.success) return { ok: false, why: "the Deco units could not be read" };
    if (p.gateway !== dhcp.data.gateway) return { ok: false, why: "the gateway is the Deco's own" };
    const hostIps = (nets ?? []).filter((n) => inNetwork(n.ip, lan.data.lan_ip)).map((n) => n.ip);
    if (hostIps.length === 0) {
      return { ok: false, why: "this computer's address on the Deco's network is not known" };
    }
    const problems = dhcpRangeProblems(p.start_ip as string, p.end_ip as string, {
      lan: lan.data.lan_ip,
      inUse: dhcp.data.ip_amount_in_use ?? null,
      keep: keepList({
        reservations: reserved,
        hostIps,
        nodeIps: nodes.data.device_list.flatMap((n) => (n.ip ? [n.ip] : [])),
        lanIp: lan.data.lan_ip.ip,
        pool: { start: dhcp.data.start_ip, end: dhcp.data.end_ip },
      }),
    });
    return problems.length > 0 ? { ok: false, why: problems[0]!.message } : { ok: true };
  }
  const next = (params as { lan_ip: { ip: string; mask: string } }).lan_ip;
  const ipv4 = ipv4ResultSchema.safeParse(reads.ipv4);
  const info = ipv4.success ? ipv4.data.wan?.ip_info : undefined;
  const wanNet = info?.ip && info.mask ? { ip: info.ip, mask: info.mask } : null;
  const wan = [...(lan.data.dns_server_ip ?? []), ...(lan.data.wan_ip ?? [])].filter(
    (a) => a !== lan.data.lan_ip.ip,
  );
  const why = lanNetworkProblem(next, lan.data.lan_ip, { wanAddrs: wan, wanNet, nets });
  if (why) return { ok: false, why };
  const out = reserved.filter((ip) => !inNetwork(ip, next));
  return out.length > 0
    ? {
        ok: false,
        why: `reserved addresses would fall outside the new network: ${out.join(", ")}`,
      }
    : { ok: true };
}

// After a LAN IP change: the DHCP pool and gateway must be inside the new network, else the pool
// was not carried over (docs/protocol/lan.md question 4) and every device would be left without
// a usable lease. Null: fine.
export function dhcpInNetworkProblem(lan: unknown, dhcp: unknown): string | null {
  const l = lanIpResultSchema.safeParse(lan);
  const d = dhcpReadSchema.safeParse(dhcp);
  if (!l.success || !d.success)
    return "the LAN address or the DHCP settings could not be read back";
  const outside = [d.data.start_ip, d.data.end_ip, d.data.gateway].filter(
    (a): a is string => typeof a === "string" && !inNetwork(a, l.data.lan_ip),
  );
  return outside.length > 0
    ? `the DHCP pool or gateway (${outside.join(", ")}) is not inside the new network ${l.data.lan_ip.ip}`
    : null;
}

export const DHCP_POOL_REFUSAL =
  "Changing the pool (Start IP, End IP) is not available yet: only the DNS servers have been verified on this Deco";

// The shapes of a DHCP_SET body against the Deco's fresh read: a body that moves start_ip, end_ip or
// gateway away from the read is `dhcp-pool` (inferred); DNS-only changes and write-backs are `dhcp`.
// Fails closed: an unreadable DHCP_GET counts as a pool change.
export function dhcpShapesAgainst(params: unknown, current: unknown): LanShape[] {
  const read = dhcpReadSchema.safeParse(current);
  const p = isObj(params) ? params : {};
  if (!read.success) return ["dhcp-pool"];
  const same =
    p.start_ip === read.data.start_ip &&
    p.end_ip === read.data.end_ip &&
    p.gateway === read.data.gateway;
  return same ? ["dhcp"] : ["dhcp-pool"];
}

// Fields of a restore body that are not settings: they follow the Deco and are never compared.
export const isDerivedLanPath = (write: string, path: string): boolean =>
  write === "DHCP_SET" && (path === "ip_amount_in_use" || path === "gateway");
