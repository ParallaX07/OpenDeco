// The IPv6 write bodies, in one place: the strict write-back builder (the
// live script) and the form builder (the service). Pure. Body source:
// docs/protocol/ipv6.md. Never invent fields, never echo read-only keys
// (ip_info.ip, lan.ip, lan.prefix, wan_version).

import type { WriteBody } from "../../deco/port.ts";
import { WRITABLE_ASSIGNED_TYPES, type Ipv6Settings } from "../../../shared/schemas/ipv6.ts";

export type Obj = Record<string, unknown>;
export const isObj = (v: unknown): v is Obj =>
  v !== null && typeof v === "object" && !Array.isArray(v);

export type BodyResult =
  | { ok: true; kind: "off" | "on"; body: WriteBody }
  | { ok: false; why: string };

const ASSIGNED_TYPES = ["nd_proxy", "slaac", "dhcpv6", "rdnss"];
const TOP_KEYS = ["enable_ipv6", "wan_version", "wan", "lan"];
const WAN_KEYS = [
  "dial_type",
  "get_addr_type",
  "enable_prefix_delegation",
  "enable_auto_dns",
  "enable_share_ipv4",
  "user_info",
  "ip_info",
];
const LAN_KEYS = ["assigned_type", "ip", "prefix"];
const IP_INFO_KEYS = ["ip", "dns1", "dns2"];

const unknownKeys = (o: Obj, known: string[]) => Object.keys(o).filter((k) => !known.includes(k));

// The write-back body for an IPV6_GET result, from the read alone, in the
// app's shape (docs/protocol/ipv6.md "ON: the app sends ..."). Pure.
export function buildWritebackBody(read: unknown): BodyResult {
  const no = (why: string): BodyResult => ({ ok: false, why });
  if (!isObj(read)) return no("the read is not an object");
  const extra = unknownKeys(read, TOP_KEYS);
  if (extra.length > 0) return no(`unknown top-level keys: ${extra.join(", ")}`);
  if (typeof read.enable_ipv6 !== "boolean") return no("enable_ipv6 is not a boolean");
  const envelope = (params: Obj, kind: "off" | "on"): BodyResult => ({
    ok: true,
    kind,
    body: { operation: "set", params },
  });
  if (!read.enable_ipv6) {
    // Off: the only live-verified shape, and only for exactly this read.
    return Object.keys(read).length === 1
      ? envelope({ enable_ipv6: false }, "off")
      : no("IPv6 is off but the read carries more than enable_ipv6; not mapped");
  }

  // On. Our M4 (fw 1.8.2, on-read 2026-12-08, docs/capabilities.md) reports
  // `lan` and no `wan_version`: "older + lan" for the app (PedroGrilo
  // network.ts:251-252), which sends TWO requests for a change. This builder
  // deliberately sends the single full {enable_ipv6, wan, lan} body: it is only
  // for an UNCHANGED write-back. A real change uses buildSetBody (two bodies).
  // wan_version < 1 with no lan is not supported.
  if (read.wan_version === undefined) {
    if (!isObj(read.lan)) return no("wan_version absent and no lan object; v2/older undecided");
  } else if (typeof read.wan_version !== "number" || read.wan_version < 1) {
    return no("wan_version < 1 (older firmware needs two requests); not supported");
  }
  const wan = read.wan;
  if (!isObj(wan)) return no("IPv6 is on but the read has no wan object");
  const wanExtra = unknownKeys(wan, WAN_KEYS);
  if (wanExtra.length > 0) return no(`unknown wan keys: ${wanExtra.join(", ")}`);
  const dial = wan.dial_type;
  if (typeof dial !== "string") return no("wan.dial_type is missing");
  const bool = (k: string) => typeof wan[k] === "boolean";
  const sent: Obj = { dial_type: dial };

  // ceiling: the same shapes as buildSetBody (the ones that ran on the M4,
  // jobs 5-13): PPPoE + Sync IPv4 Account, Auto address, PD on, auto DNS.
  // Anything else is refused here too, so a write-back never sends a shape
  // that has not run on hardware. Widen together with buildSetBody.
  if (dial !== "pppoev6") return no(`dial_type "${dial}" is not supported (only pppoev6)`);
  if (!bool("enable_auto_dns")) return no("wan.enable_auto_dns is missing or not a boolean");
  if (wan.enable_auto_dns === false) return no("manual DNS is not supported");
  sent.enable_auto_dns = true;
  if (isObj(wan.ip_info) && unknownKeys(wan.ip_info, IP_INFO_KEYS).length > 0) {
    return no("wan.ip_info has unknown keys");
  }
  if (wan.get_addr_type !== "auto") return no("wan.get_addr_type is not auto");
  sent.get_addr_type = "auto";
  if (wan.enable_prefix_delegation !== undefined) {
    if (!bool("enable_prefix_delegation")) return no("wan.enable_prefix_delegation not boolean");
    if (wan.enable_prefix_delegation === false) return no("prefix delegation off is not supported");
    sent.enable_prefix_delegation = true;
  }
  // Credentials' encoding is unsettled (docs/protocol/ipv6.md): only the Sync
  // IPv4 Account case, which sends none.
  if (wan.enable_share_ipv4 !== true) {
    return no("pppoev6 without Sync IPv4 Account needs credentials; not supported");
  }
  sent.enable_share_ipv4 = true;

  const params: Obj = { enable_ipv6: true, wan: sent };
  if (read.lan !== undefined) {
    const lan = read.lan;
    if (!isObj(lan) || unknownKeys(lan, LAN_KEYS).length > 0) return no("lan has unknown keys");
    if (typeof lan.assigned_type !== "string" || !ASSIGNED_TYPES.includes(lan.assigned_type)) {
      return no("lan.assigned_type is missing or not a known value");
    }
    // ceiling: same as buildSetBody, slaac/dhcpv6 only.
    if (!(WRITABLE_ASSIGNED_TYPES as readonly string[]).includes(lan.assigned_type)) {
      return no(`lan.assigned_type "${lan.assigned_type}" is not supported (slaac, dhcpv6)`);
    }
    params.lan = { assigned_type: lan.assigned_type };
  }
  return envelope(params, "on");
}

export type SetResult =
  | { ok: true; kind: "off" | "on"; bodies: WriteBody[] }
  | { ok: false; why: string };

// The bodies for a change made in the form, in the app's shape. Same
// strictness as buildWritebackBody: only the keys the app sends for the type,
// never read-only keys, never credentials. Send the bodies IN ORDER, each as
// its own gate job.
//   off:  one {enable_ipv6:false}
//   on:   fw 1.8.2 on our M4 (on-read 2026-12-08, docs/capabilities.md) reports `lan` and no wan_version, which the app treats as
//         "older + lan" (PedroGrilo network.ts:251-252): first
//         {enable_ipv6:true, wan}, then the full {enable_ipv6:true, wan, lan}.
//         A read with wan_version >= 1 takes the single full body.
// `base` is the read the form was based on (for wan_version); without it the
// M4 shape is assumed.
export function buildSetBody(d: Ipv6Settings, base?: unknown): SetResult {
  const no = (why: string): SetResult => ({ ok: false, why });
  const body = (params: Obj): WriteBody => ({ operation: "set", params });
  if (!d.enabled) return { ok: true, kind: "off", bodies: [body({ enable_ipv6: false })] };
  // ceiling: only the shape IPV6_SET ran with on the M4 (jobs 5-13) is sent:
  // PPPoE + Sync IPv4 Account, Auto address, prefix delegation on, auto DNS.
  // Other types, address modes and PD off have an app-derived body that has
  // never run on hardware. Widen after a live run and a capabilities entry.
  if (d.connectionType !== "pppoev6") {
    return no(
      `the "${d.connectionType}" connection type is not supported: its body has never run on hardware`,
    );
  }
  if (!d.syncIpv4Account) {
    return no("PPPoE without Sync IPv4 Account needs credentials; not supported");
  }
  if (d.getAddrType !== "auto") {
    return no(`Get IPv6 Address "${d.getAddrType}" is not supported: only Auto has run on the M4`);
  }
  // ceiling: Assigned Type slaac/dhcpv6 only (M4 jobs 10-13); nd_proxy and rdnss
  // have never run. Widen after a live run.
  if (!WRITABLE_ASSIGNED_TYPES.includes(d.assignedType)) {
    return no(`Assigned Type "${d.assignedType}" is not supported: it has never run on the M4`);
  }
  if (!d.prefixDelegation) {
    return no("Prefix Delegation off is not supported: it has never run on the M4");
  }
  const wan: Obj = {
    dial_type: d.connectionType,
    enable_auto_dns: d.autoDns,
    get_addr_type: d.getAddrType,
    enable_prefix_delegation: d.prefixDelegation,
  };
  // ceiling: manual DNS adds `wan.ip_info`, a key no verified IPV6_SET has sent
  // (M4 jobs 5-13 all ran with auto DNS). Refused until a live run verifies it.
  if (!d.autoDns) {
    return no("manual IPv6 DNS is not supported yet: its body has never run on the M4");
  }
  wan.enable_share_ipv4 = true;
  const full = body({ enable_ipv6: true, wan, lan: { assigned_type: d.assignedType } });
  const v = isObj(base) ? base.wan_version : undefined;
  const older = v === undefined || (typeof v === "number" && v < 1);
  if (typeof v !== "undefined" && typeof v !== "number") return no("wan_version is not a number");
  return {
    ok: true,
    kind: "on",
    bodies: older ? [body({ enable_ipv6: true, wan }), full] : [full],
  };
}
