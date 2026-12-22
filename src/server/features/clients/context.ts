// What the client writes and the client detail view need to know: the client,
// blocked and reservation lists, the Deco's own addresses, and who is asking.
// Every router read goes through the read layer.

import { macKey } from "../../../shared/mac.ts";
import { deviceListResultSchema } from "../../../shared/schemas/deviceList.ts";
import {
  bandwidthResultSchema,
  blockedListResultSchema,
  clientLeaseResultSchema,
  clientListResultSchema,
  dhcpResultSchema,
  ipv4ResultSchema,
  lanIpResultSchema,
  reservationListResultSchema,
} from "../../../shared/schemas/routerReads.ts";
import { readMeta, tryGet, type ReadResult, type Reads } from "../reads.ts";
import { hostIsOnLan, type GuardContext, type Identity } from "./guard.ts";

export type ClientEntry = ReturnType<typeof clientListResultSchema.parse>["client_list"][number];
export type BlockedEntry = ReturnType<typeof blockedListResultSchema.parse>["client_list"][number];
export type Reservation = { mac: string; ip: string };

export type ClientsContext = {
  clients: ClientEntry[];
  priorityCountMax: number | null;
  blocked: BlockedEntry[];
  blockedMax: number | null;
  reservations: Reservation[];
  reservationsMax: number | null;
  lan: { ip: string; mask: string } | null;
  // DHCP_GET pool and CLIENT_LEASE_GET; null when not readable.
  pool: { start: string; end: string } | null;
  leases: Reservation[] | null;
  guard: GuardContext;
  meta: { readAt: number; stale: boolean };
  // Priority prerequisite (QoS on with a bandwidth set); null when BANDWIDTH_GET could not be read.
  qosReady: boolean | null;
};

const identity = (macs: (string | undefined)[], ips: (string | undefined)[]): Identity => ({
  macs: new Set(macs.filter((m): m is string => !!m).map(macKey)),
  ips: new Set(ips.filter((i): i is string => !!i)),
});

export async function loadContext(
  reads: Reads,
  who: { requesterIp: string | undefined; requesterMac?: string; host: Identity },
): Promise<ClientsContext> {
  const [list, blocked, resv, devices, ipv4, lan, dhcp, bw, lease] = await Promise.all([
    reads.get("CLIENT_LIST_GET"),
    reads.get("BLOCKED_LIST_GET"),
    reads.get("IP_RESERVATION_LIST_GET"),
    reads.get("DEVICE_LIST_GET"),
    tryGet(reads, "IPV4_GET"),
    tryGet(reads, "LAN_IP_GET"),
    tryGet(reads, "DHCP_GET"),
    tryGet(reads, "BANDWIDTH_GET"),
    tryGet(reads, "CLIENT_LEASE_GET"),
  ]);
  const clientRead = clientListResultSchema.parse(list.value);
  const blockedRead = blockedListResultSchema.parse(blocked.value);
  const resvRead = reservationListResultSchema.parse(resv.value);
  const nodes = deviceListResultSchema.parse(devices.value).device_list;
  const lanIp = lan ? lanIpResultSchema.safeParse(lan.value) : undefined;
  const wanGateway = ipv4 ? ipv4ResultSchema.safeParse(ipv4.value) : undefined;
  const dhcpRead = dhcp ? dhcpResultSchema.safeParse(dhcp.value) : undefined;
  const leaseRead = lease ? clientLeaseResultSchema.safeParse(lease.value) : undefined;
  const dhcpData = dhcpRead?.success ? dhcpRead.data : undefined;

  const gateways = new Set(
    [
      wanGateway?.success ? wanGateway.data.wan?.ip_info?.gateway : undefined,
      lanIp?.success ? lanIp.data.lan_ip.ip : undefined,
      dhcpRead?.success ? dhcpRead.data.gateway : undefined,
    ].filter((v): v is string => !!v),
  );
  const requester = clientRead.client_list.find(
    (c) =>
      c.online === true &&
      ((who.requesterIp !== undefined && c.ip === who.requesterIp) ||
        (who.requesterMac !== undefined && macKey(c.mac) === who.requesterMac)),
  );
  const bandwidthRead = bw ? bandwidthResultSchema.safeParse(bw.value) : undefined;
  const qos = bandwidthRead?.success ? bandwidthRead.data : undefined;
  const maybe = (r: ReadResult | null): ReadResult[] => (r ? [r] : []);

  return {
    clients: clientRead.client_list,
    priorityCountMax: clientRead.priority_count_max ?? null,
    blocked: blockedRead.client_list,
    blockedMax: blockedRead.max_count ?? null,
    reservations: resvRead.reservation_list,
    reservationsMax: resvRead.reservation_list_max_count ?? null,
    lan: lanIp?.success ? lanIp.data.lan_ip : null,
    pool:
      dhcpData?.start_ip && dhcpData.end_ip
        ? { start: dhcpData.start_ip, end: dhcpData.end_ip }
        : null,
    leases: leaseRead?.success ? leaseRead.data.client_lease : null,
    guard: {
      requesterIp: who.requesterIp,
      requesterMac: requester ? macKey(requester.mac) : undefined,
      host: who.host,
      hostOnLan: hostIsOnLan(who.host, lanIp?.success ? lanIp.data.lan_ip : null),
      nodes: identity(
        nodes.flatMap((n) => [n.mac, n.bssid_2g, n.bssid_5g]),
        nodes.map((n) => n.ip),
      ),
      gateways,
      // Without the WAN read the guard cannot rule the upstream out.
      gatewaysKnown: wanGateway?.success === true,
    },
    meta: readMeta([
      list,
      blocked,
      resv,
      devices,
      ...maybe(ipv4),
      ...maybe(lan),
      ...maybe(dhcp),
      ...maybe(lease),
    ]),
    qosReady:
      typeof qos?.has_set_bandwidth === "boolean"
        ? qos.has_set_bandwidth && qos.enable === true
        : null,
  };
}

export const findClient = (ctx: ClientsContext, mac: string) =>
  ctx.clients.find((c) => macKey(c.mac) === macKey(mac));
export const findBlocked = (ctx: ClientsContext, mac: string) =>
  ctx.blocked.find((c) => macKey(c.mac) === macKey(mac));
export const findReservation = (ctx: ClientsContext, mac: string) =>
  ctx.reservations.find((r) => macKey(r.mac) === macKey(mac));
