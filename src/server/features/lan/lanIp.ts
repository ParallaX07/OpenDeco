// More -> Advanced -> LAN IP: the Deco's own address and subnet mask. The write (0x4212,
// {lan_ip: {ip, mask}}, docs/protocol/lan.md section 8) re-addresses the whole LAN: every device,
// the panel host and the panel's own connection to the Deco get a new address. It is the most
// disruptive write of the panel, watched (Keep Changes / Revert, the check and the revert run
// against the new address: the session is retargeted by the gate), app-derived and graded `inferred`: job
// 81 (2026-12-21) was a same-value write-back only, and real changes are refused (user,
// 2026-12-21) until a live LAN IP change is tested. Guarded.
//
// Open (lan.md question 4): whether the Deco moves the DHCP pool, the reservations, the port
// forwards and the routes along. The panel does not assume it: a change that would strand a
// reservation is refused, and the screen says what may be left behind.
//
// Live scripts call this service, never a raw spec.

import { ipv4ToInt } from "../../../shared/ipv4.ts";
import { LAN_MASKS } from "../../../shared/lanRules.ts";
import { type LanIpSaveRequest, type LanIpView } from "../../../shared/schemas/lanIp.ts";
import {
  dhcpResultSchema,
  ipv4ResultSchema,
  lanIpResultSchema,
  reservationListResultSchema,
} from "../../../shared/schemas/routerReads.ts";
import { localHostNets } from "../../hostNets.ts";
import { lanNetworkProblem, type HostNet } from "../../gate/lanBody.ts";
import { refuse, versionOf, type Started } from "../ipv6/ipv6.ts";
import { readMeta, tryGet, type Reads } from "../reads.ts";
import { loadLanFacts, loadKeep, preflight, start, type Deps } from "./common.ts";
import { lanWriteState } from "./dhcp.ts";

const AREA = "lan";
const WATCHED = [
  "LAN_IP_GET",
  "DHCP_GET",
  "IP_RESERVATION_LIST_GET",
  "IPV4_GET",
  "DEVICE_LIST_GET",
  "CLIENT_LIST_GET",
  "CLIENT_LEASE_GET",
];

const countOf = (v: unknown, key: string): number | null => {
  const list = (v as Record<string, unknown> | undefined)?.[key];
  return Array.isArray(list) ? list.length : null;
};

export type LanIpDeps = Deps & { hostNets?: () => HostNet[] };

export async function loadLanIp(
  reads: Reads,
  nets: () => HostNet[] = localHostNets,
): Promise<LanIpView> {
  const [r, facts, keep, pf, routes] = await Promise.all([
    reads.get("LAN_IP_GET"),
    loadLanFacts(reads),
    loadKeep(reads, nets),
    tryGet(reads, "PORT_FORWARDING_LIST_GET"),
    tryGet(reads, "ROUTE_STATIC_LIST_GET"),
  ]);
  const v = lanIpResultSchema.parse(r.value);
  const resv = keep.keep?.filter((k) => k.why === "Address Reservation").map((k) => k.ip) ?? null;
  const dhcp = facts.results[3] ? dhcpResultSchema.safeParse(facts.results[3].value) : undefined;
  return {
    ...readMeta([r, pf, routes, ...facts.results, ...keep.results]),
    ip: v.lan_ip.ip,
    mask: v.lan_ip.mask,
    masks: [...LAN_MASKS],
    avoid: facts.wanAddrs,
    reservedIps: resv,
    pool:
      dhcp?.success && dhcp.data.start_ip && dhcp.data.end_ip
        ? { start: dhcp.data.start_ip, end: dhcp.data.end_ip }
        : null,
    hostIps: keep.hostIps,
    portForwardCount: pf ? countOf(pf.value, "port_forwarding_list") : null,
    routeCount: routes ? countOf(routes.value, "route_static_list") : null,
    writable: lanWriteState("LAN_IP_SET"),
    version: versionOf(r.value),
  };
}

// `writeBack` is for live scripts: it sends the current address again (no route passes it).
export async function saveLanIp(
  deps: LanIpDeps,
  req: LanIpSaveRequest,
  opts: { writeBack?: boolean } = {},
): Promise<Started> {
  const refused = preflight(deps, AREA);
  if (refused) return refused;
  deps.reads.invalidate(...WATCHED);
  const [r, facts, resv, ipv4Read] = await Promise.all([
    deps.reads.get("LAN_IP_GET"),
    loadLanFacts(deps.reads),
    tryGet(deps.reads, "IP_RESERVATION_LIST_GET"),
    tryGet(deps.reads, "IPV4_GET"),
  ]);
  const ipv4 = ipv4Read ? ipv4ResultSchema.safeParse(ipv4Read.value) : { success: false as const };
  if (versionOf(r.value) !== req.version) {
    return refuse("conflict", "LAN IP changed since you opened it. Reload and retry.", "stale");
  }
  const read = lanIpResultSchema.parse(r.value);
  const next = req.settings;
  if (next.ip === read.lan_ip.ip && next.mask === read.lan_ip.mask && !opts.writeBack) {
    return refuse("invalid", "Nothing changed", "unsupported");
  }
  // The internet-side addresses must be known and stay outside the new network, the new network
  // must not overlap the WAN network or another network of this computer, and this computer must
  // already be able to reach the Deco at the new address (gate/lanBody.ts lanNetworkProblem).
  if (!facts.wanAddrs) {
    return refuse(
      "invalid",
      "The internet-side addresses could not be read, so the new network cannot be checked",
      "unsupported",
    );
  }
  const info = ipv4.success ? ipv4.data.wan?.ip_info : undefined;
  const why = lanNetworkProblem(next, read.lan_ip, {
    wanAddrs: facts.wanAddrs.filter((a) => a !== read.lan_ip.ip),
    wanNet: info?.ip && info.mask ? { ip: info.ip, mask: info.mask } : null,
    nets: (deps.hostNets ?? localHostNets)(),
  });
  if (why) return refuse("invalid", why, "unsupported");
  // Reservations the new network would strand (the Deco rejects them: -4201).
  const list = resv ? reservationListResultSchema.safeParse(resv.value) : undefined;
  if (!list?.success) {
    return refuse("invalid", "The Address Reservations could not be read", "unsupported");
  }
  const a = ipv4ToInt(next.ip)!;
  const m = ipv4ToInt(next.mask)!;
  const out = list.data.reservation_list.filter(
    (x) => ((ipv4ToInt(x.ip) ?? 0) & m) >>> 0 !== (a & m) >>> 0,
  );
  if (out.length > 0) {
    return refuse(
      "invalid",
      `These Address Reservations would fall outside the new network: ${out.map((x) => x.ip).join(", ")}. Remove them first.`,
      "unsupported",
    );
  }
  const old = { ip: read.lan_ip.ip, mask: read.lan_ip.mask };
  return start(
    deps,
    {
      area: AREA,
      write: "LAN_IP_SET",
      read: "LAN_IP_GET",
      body: { operation: "set", params: { lan_ip: { ip: next.ip, mask: next.mask } } },
      paths: ["lan_ip.ip", "lan_ip.mask"],
      disruptive: true,
      confirm: req.confirm,
      // The address as it was.
      restore: (snapshot) => {
        const snap = lanIpResultSchema.parse(snapshot);
        return {
          operation: "set",
          params: { lan_ip: { ip: snap.lan_ip.ip, mask: snap.lan_ip.mask } },
        };
      },
      expectedPaths: {
        read: "LAN_IP_GET",
        values: { "lan_ip.ip": old.ip, "lan_ip.mask": old.mask },
      },
    },
    WATCHED,
  );
}
