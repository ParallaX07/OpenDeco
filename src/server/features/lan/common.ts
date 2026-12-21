// What the NAT Forwarding, DDNS and Static Routing services share: why a write would be refused
// before it is typed, gate submission with the refusal in words, and the Deco's own addresses.

import { NOT_VERIFIED_HINT } from "../../../shared/schemas/hints.ts";
import { deviceListResultSchema } from "../../../shared/schemas/deviceList.ts";
import type { Writable } from "../../../shared/schemas/nat.ts";
import {
  dhcpResultSchema,
  ipv4ResultSchema,
  lanIpResultSchema,
  reservationListResultSchema,
} from "../../../shared/schemas/routerReads.ts";
import { getEntry } from "../../deco/registry.ts";
import type { Gate, WriteSpec } from "../../gate/jobs.ts";
import { GateRefusedError } from "../../gate/policy.ts";
import { dhcpReadSchema } from "../../../shared/schemas/dhcp.ts";
import { inNetwork } from "../../../shared/lanRules.ts";
import { keepList, type HostNet, type KeepItem } from "../../gate/lanBody.ts";
import { refuse, type Started } from "../ipv6/ipv6.ts";
import { tryGet, type ReadResult, type Reads } from "../reads.ts";

export type Deps = {
  reads: Reads;
  // `preflight` lets a write be refused before the router is read at all.
  gate: Pick<Gate, "submit"> & Partial<Pick<Gate, "preflight">>;
};

// Why a write would be refused now, for the screen. The gate decides; this only tells the user
// before they try. Below m4-verified the gate refuses the write.
export function writeState(...writes: string[]): Writable {
  const weak = writes.some((w) => getEntry(w)?.grade !== "m4-verified");
  return weak ? { ok: false, reason: NOT_VERIFIED_HINT } : { ok: true, reason: null };
}

// A gate refusal before anything was queued, in words the screen can show.
export function fromGate(err: unknown): Started {
  if (!(err instanceof GateRefusedError)) throw err;
  const text: Partial<Record<GateRefusedError["reason"], string>> = {
    unverified: `${NOT_VERIFIED_HINT}: the panel does not send this change until it has been verified on this Deco.`,
  };
  return refuse(
    err.reason === "unconfirmed" ? "invalid" : "conflict",
    text[err.reason] ?? err.message,
    err.reason,
  );
}

// Refuses before any router read when the area is off or writes are stopped.
export function preflight(deps: Deps, area: string): Started | undefined {
  try {
    deps.gate.preflight?.(area);
  } catch (err) {
    return fromGate(err);
  }
}

export function start(deps: Deps, spec: WriteSpec, invalidate: string[]): Started {
  try {
    const s = deps.gate.submit(spec);
    const finished = s.finished
      .then((job) => [job])
      .finally(() => deps.reads.invalidate(...invalidate));
    return { ok: true, jobId: s.jobId, jobIds: [s.jobId], warning: null, finished };
  } catch (err) {
    return fromGate(err);
  }
}

// The Deco's LAN and every address that is its own (nodes, LAN IP, gateways). `known` is false
// when a read failed: the addresses can then not be ruled out, so a feature refuses.
export type LanFacts = {
  lan: { ip: string; mask: string } | null;
  decoIps: Set<string>;
  known: boolean;
  // The WAN IP, its gateway and the DNS servers; null unless both reads that give them answered.
  wanAddrs: string[] | null;
  // The DNS servers the Deco itself uses upstream (LAN_IP_GET dns_server_ip, IPV4_GET dns1/dns2); null
  // unless both reads answered.
  upstreamDns: string[] | null;
  results: (ReadResult | null)[];
};

export async function loadLanFacts(reads: Reads): Promise<LanFacts> {
  const [lan, devices, ipv4, dhcp] = await Promise.all([
    tryGet(reads, "LAN_IP_GET"),
    tryGet(reads, "DEVICE_LIST_GET"),
    tryGet(reads, "IPV4_GET"),
    tryGet(reads, "DHCP_GET"),
  ]);
  const lanRead = lan ? lanIpResultSchema.safeParse(lan.value) : undefined;
  const nodes = devices ? deviceListResultSchema.safeParse(devices.value) : undefined;
  const wan = ipv4 ? ipv4ResultSchema.safeParse(ipv4.value) : undefined;
  const pool = dhcp ? dhcpResultSchema.safeParse(dhcp.value) : undefined;
  const ips = [
    lanRead?.success ? lanRead.data.lan_ip.ip : undefined,
    wan?.success ? wan.data.wan?.ip_info?.gateway : undefined,
    pool?.success ? pool.data.gateway : undefined,
    ...(nodes?.success ? nodes.data.device_list.map((n) => n.ip) : []),
  ];
  const wanAddrs =
    lanRead?.success && wan?.success
      ? [
          ...(lanRead.data.dns_server_ip ?? []),
          ...(lanRead.data.wan_ip ?? []),
          wan.data.wan?.ip_info?.ip,
          wan.data.wan?.ip_info?.gateway,
          wan.data.wan?.ip_info?.dns1,
          wan.data.wan?.ip_info?.dns2,
        ].filter((v): v is string => !!v)
      : null;
  const upstreamDns =
    lanRead?.success && wan?.success
      ? [
          ...(lanRead.data.dns_server_ip ?? []),
          wan.data.wan?.ip_info?.dns1,
          wan.data.wan?.ip_info?.dns2,
        ].filter((v): v is string => !!v)
      : null;
  return {
    wanAddrs,
    upstreamDns,
    lan: lanRead?.success ? lanRead.data.lan_ip : null,
    decoIps: new Set(ips.filter((v): v is string => !!v)),
    known: lanRead?.success === true && nodes?.success === true,
    results: [lan, devices, ipv4, dhcp],
  };
}

// What a DHCP pool change must keep inside it, wherever those addresses are now: every Address
// Reservation, this computer and every Deco unit (gate/lanBody.ts keepList). `keep` is null when
// something needed could not be read, or when this computer has no address on the Deco's network:
// a change is then refused.
export type KeepFacts = {
  lan: { ip: string; mask: string } | null;
  keep: KeepItem[] | null;
  hostIps: string[];
  results: (ReadResult | null)[];
};

export async function loadKeep(reads: Reads, nets: () => HostNet[]): Promise<KeepFacts> {
  const [lan, resv, devices, dhcp] = await Promise.all([
    tryGet(reads, "LAN_IP_GET"),
    tryGet(reads, "IP_RESERVATION_LIST_GET"),
    tryGet(reads, "DEVICE_LIST_GET"),
    tryGet(reads, "DHCP_GET"),
  ]);
  const pool = dhcp ? dhcpReadSchema.safeParse(dhcp.value) : undefined;
  const lanRead = lan ? lanIpResultSchema.safeParse(lan.value) : undefined;
  const resvRead = resv ? reservationListResultSchema.safeParse(resv.value) : undefined;
  const nodes = devices ? deviceListResultSchema.safeParse(devices.value) : undefined;
  const results = [lan, resv, devices, dhcp];
  const lanIp = lanRead?.success ? lanRead.data.lan_ip : null;
  if (!lanIp || !resvRead?.success || !nodes?.success || !pool?.success) {
    return { lan: lanIp, keep: null, hostIps: [], results };
  }
  const hostIps = nets()
    .filter((n) => inNetwork(n.ip, lanIp))
    .map((n) => n.ip);
  if (hostIps.length === 0) return { lan: lanIp, keep: null, hostIps, results };
  return {
    lan: lanIp,
    hostIps,
    results,
    keep: keepList({
      reservations: resvRead.data.reservation_list.map((r) => r.ip),
      hostIps,
      nodeIps: nodes.data.device_list.flatMap((n) => (n.ip ? [n.ip] : [])),
      lanIp: lanIp.ip,
      pool: { start: pool.data.start_ip, end: pool.data.end_ip },
    }),
  };
}
