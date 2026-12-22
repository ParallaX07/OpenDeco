// More -> Advanced -> DHCP Server: the pool, the DNS servers and the clients that hold a lease. The
// write (0x4214, read-modify-write, docs/protocol/lan.md section 6) is disruptive and watched
// (Keep Changes / Revert). Only DNS changes (and same-value write-backs) are m4-verified
// (2026-12-21, jobs 77-80); a change to Start IP, End IP or gateway is the `dhcp-pool` shape,
// still inferred, and the gate refuses it. Guarded, area `lan`. Every check below fails closed when a read it needs is missing.
//
// Live scripts call this service, never a raw spec: the range guard runs here and again in the gate.
//
// Smart DHCP (0x4093) is shown read-only: no M4 app row in Router mode, its effect is unknown.

import { localHostNets } from "../../hostNets.ts";
import type { HostNet } from "../../gate/lanBody.ts";
import { dhcpRangeProblems } from "../../../shared/lanRules.ts";
import {
  dhcpReadSchema,
  smartDhcpReadSchema,
  type DhcpSaveRequest,
  type DhcpView,
} from "../../../shared/schemas/dhcp.ts";
import {
  clientLeaseResultSchema,
  clientListResultSchema,
  reservationListResultSchema,
} from "../../../shared/schemas/routerReads.ts";
import { macKey } from "../../../shared/mac.ts";
import { getEntry } from "../../deco/registry.ts";
import { DHCP_KEYS } from "../../gate/lanBody.ts";
import { ENABLED_GUARDED } from "../../deco/denylist.ts";
import { NOT_VERIFIED_HINT } from "../../../shared/schemas/hints.ts";
import type { Writable } from "../../../shared/schemas/nat.ts";
import { decodeText } from "../decode.ts";
import { refuse, versionOf, type Started } from "../ipv6/ipv6.ts";
import { readMeta, tryGet, type Reads } from "../reads.ts";
import { loadKeep, preflight, start, type Deps } from "./common.ts";

const AREA = "lan";
const WATCHED = ["DHCP_GET", "LAN_IP_GET", "IP_RESERVATION_LIST_GET", "CLIENT_LEASE_GET"];

export const SMART_DHCP_NOTE =
  "Smart DHCP cannot be changed here: the Deco app has no such setting on this model in router mode, and what it would do is not known.";

// Why a write would be refused now, for the screen (the gate decides).
export function lanWriteState(write: "DHCP_SET" | "LAN_IP_SET"): Writable {
  const entry = getEntry(write);
  if (entry?.grade !== "m4-verified") return { ok: false, reason: NOT_VERIFIED_HINT };
  if (!ENABLED_GUARDED.has(entry.opcode)) {
    return { ok: false, reason: "This write is not enabled yet (guarded, needs an amendment)" };
  }
  return { ok: true, reason: null };
}

export type DhcpDeps = Deps & { hostNets?: () => HostNet[] };

export async function loadDhcp(
  reads: Reads,
  nets: () => HostNet[] = localHostNets,
): Promise<DhcpView> {
  const [r, lease, list, smart, resv, facts] = await Promise.all([
    reads.get("DHCP_GET"),
    tryGet(reads, "CLIENT_LEASE_GET"),
    tryGet(reads, "CLIENT_LIST_GET"),
    tryGet(reads, "SMART_DHCP_GET"),
    tryGet(reads, "IP_RESERVATION_LIST_GET"),
    loadKeep(reads, nets),
  ]);
  const v = dhcpReadSchema.parse(r.value);
  const leases = lease ? clientLeaseResultSchema.safeParse(lease.value) : undefined;
  const clients = list ? clientListResultSchema.safeParse(list.value) : undefined;
  const listed = new Map(
    clients?.success ? clients.data.client_list.map((c) => [macKey(c.mac), c] as const) : [],
  );
  const reservations = resv ? reservationListResultSchema.safeParse(resv.value) : undefined;
  const reserved = new Map(
    reservations?.success
      ? reservations.data.reservation_list.map((x) => [macKey(x.mac), x.ip] as const)
      : [],
  );
  const sm = smart ? smartDhcpReadSchema.safeParse(smart.value) : undefined;
  return {
    ...readMeta([r, lease, list, smart, resv, ...facts.results]),
    settings: {
      startIp: v.start_ip,
      endIp: v.end_ip,
      dns1: v.dns1 ?? "",
      dns2: v.dns2 ?? "",
    },
    gateway: v.gateway ?? null,
    inUse: v.ip_amount_in_use ?? null,
    lan: facts.lan,
    keep: facts.keep,
    smart: { enabled: sm?.success ? sm.data.enable : null, note: SMART_DHCP_NOTE },
    leases: leases?.success
      ? leases.data.client_lease.map((l) => {
          const client = listed.get(macKey(l.mac));
          return {
            mac: l.mac,
            ip: l.ip,
            name: decodeText(client?.name) || null,
            clientMac: client?.mac ?? null,
            reservedIp: reserved.get(macKey(l.mac)) ?? null,
          };
        })
      : null,
    reservationsRead: reservations?.success === true,
    writable: lanWriteState("DHCP_SET"),
    version: versionOf(r.value),
  };
}

// `writeBack` is for live scripts: it sends the current values again (no route passes it).
export async function saveDhcp(
  deps: DhcpDeps,
  req: DhcpSaveRequest,
  opts: { writeBack?: boolean } = {},
): Promise<Started> {
  const refused = preflight(deps, AREA);
  if (refused) return refused;
  deps.reads.invalidate(...WATCHED);
  const [r, facts] = await Promise.all([
    deps.reads.get("DHCP_GET"),
    loadKeep(deps.reads, deps.hostNets ?? localHostNets),
  ]);
  // The server's own raw read is the base, never anything the client sent.
  if (versionOf(r.value) !== req.version) {
    return refuse(
      "conflict",
      "DHCP Server changed since you opened it. Reload and retry.",
      "stale",
    );
  }
  const read = dhcpReadSchema.parse(r.value);
  if (typeof read.gateway !== "string" || typeof read.ip_amount_in_use !== "number") {
    return refuse(
      "invalid",
      "The Deco did not report its gateway and addresses in use",
      "unsupported",
    );
  }
  if (!facts.lan || !facts.keep) {
    return refuse(
      "invalid",
      "The network, the reservations, this computer or the Deco units could not be read, so the pool cannot be checked",
      "unsupported",
    );
  }
  const s = req.settings;
  const problems = dhcpRangeProblems(s.startIp, s.endIp, {
    lan: facts.lan,
    inUse: read.ip_amount_in_use,
    keep: facts.keep,
  });
  if (problems.length > 0)
    return refuse("invalid", problems.map((p) => p.message).join(" "), "unsupported");
  const unchanged =
    s.startIp === read.start_ip &&
    s.endIp === read.end_ip &&
    s.dns1 === (read.dns1 ?? "") &&
    s.dns2 === (read.dns2 ?? "");
  if (unchanged && !opts.writeBack) return refuse("invalid", "Nothing changed", "unsupported");
  // The whole read, edited: gateway and addresses in use go back as read.
  const params = {
    start_ip: s.startIp,
    end_ip: s.endIp,
    dns1: s.dns1,
    dns2: s.dns2,
    gateway: read.gateway,
    ip_amount_in_use: read.ip_amount_in_use,
  };
  return start(
    deps,
    {
      area: AREA,
      write: "DHCP_SET",
      read: "DHCP_GET",
      body: { operation: "set", params },
      paths: ["start_ip", "end_ip", "dns1", "dns2"],
      disruptive: true,
      confirm: req.confirm,
      // The pool as it was, the whole read back (the Deco holds the gateway and the count).
      restore: (snapshot) => {
        const snap = dhcpReadSchema.parse(snapshot) as Record<string, unknown>;
        return {
          operation: "set",
          params: Object.fromEntries(
            DHCP_KEYS.map((k) => [k, snap[k] ?? (k === "dns1" || k === "dns2" ? "" : undefined)]),
          ),
        };
      },
      allowNewKeys: true,
      expectedPaths: {
        read: "DHCP_GET",
        values: {
          start_ip: read.start_ip,
          end_ip: read.end_ip,
          dns1: read.dns1 ?? "",
          dns2: read.dns2 ?? "",
        },
      },
    },
    WATCHED,
  );
}
