// IPV6_SET (0x4007) is m4-verified only for the shapes in docs/capabilities.md
// (jobs 5-13: off; PPPoE + Sync IPv4 Account, Auto address, Prefix Delegation
// on, auto DNS; Assigned Type slaac / dhcpv6). The gate reads the shapes off
// the body and refuses any below m4-verified unless it allows unverified, the
// way it does for WIRELESS_SET. Nothing here refuses a body outright: unknown
// keys are just an unverified shape. Pure.

import type { Grade } from "../deco/registry.ts";

export type Ipv6Shape =
  | "off"
  | "pppoev6"
  | "dynamic-ipv6"
  | "6to4"
  | "bridge"
  | "get-addr-auto"
  | "get-addr-other"
  | "pd-on"
  | "pd-off"
  | "dns-auto"
  | "dns-manual"
  | "sync-on"
  | "sync-off"
  | "assigned-verified" // slaac, dhcpv6
  | "assigned-nd-proxy-rdnss"
  | "unknown";

// Promote with the evidence written in docs/capabilities.md.
export const IPV6_SHAPE_GRADES: Readonly<Record<Ipv6Shape, Grade>> = {
  off: "m4-verified",
  pppoev6: "m4-verified",
  "dynamic-ipv6": "inferred",
  "6to4": "inferred",
  bridge: "inferred",
  "get-addr-auto": "m4-verified",
  "get-addr-other": "inferred",
  "pd-on": "m4-verified",
  "pd-off": "inferred",
  "dns-auto": "m4-verified",
  "dns-manual": "inferred",
  "sync-on": "m4-verified",
  "sync-off": "inferred",
  "assigned-verified": "m4-verified",
  "assigned-nd-proxy-rdnss": "inferred",
  unknown: "inferred",
};

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);
const KNOWN_WAN = [
  "dial_type",
  "get_addr_type",
  "enable_prefix_delegation",
  "enable_auto_dns",
  "enable_share_ipv4",
  "ip_info",
];

const sameKeys = (o: Obj, keys: readonly string[]) =>
  Object.keys(o).length === keys.length && keys.every((k) => Object.hasOwn(o, k));

// The whole bodies that ran on the M4 (docs/capabilities.md): off, and on as the
// app's `{enable_ipv6, wan}` and/or `{enable_ipv6, wan, lan}` for PPPoE + Sync
// IPv4 Account, Auto address, PD on, auto DNS, Assigned Type slaac or dhcpv6.
// A body that is not exactly one of these is "unknown", whatever its keys grade.
function isVerifiedTemplate(p: Obj): boolean {
  if (p.enable_ipv6 === false) return Object.keys(p).length === 1;
  if (p.enable_ipv6 !== true) return false;
  const { wan, lan } = p;
  if (wan === undefined && lan === undefined) return false;
  const rest = [
    "enable_ipv6",
    ...(wan !== undefined ? ["wan"] : []),
    ...(lan !== undefined ? ["lan"] : []),
  ];
  if (!sameKeys(p, rest)) return false;
  if (wan !== undefined) {
    if (!isObj(wan)) return false;
    const ok =
      sameKeys(wan, [
        "dial_type",
        "get_addr_type",
        "enable_prefix_delegation",
        "enable_auto_dns",
        "enable_share_ipv4",
      ]) &&
      wan.dial_type === "pppoev6" &&
      wan.get_addr_type === "auto" &&
      wan.enable_prefix_delegation === true &&
      wan.enable_auto_dns === true &&
      wan.enable_share_ipv4 === true;
    if (!ok) return false;
  }
  if (lan !== undefined) {
    if (!isObj(lan) || !sameKeys(lan, ["assigned_type"])) return false;
    if (lan.assigned_type !== "slaac" && lan.assigned_type !== "dhcpv6") return false;
  }
  return true;
}

export function ipv6Shapes(params: unknown): Ipv6Shape[] {
  if (!isObj(params)) return ["unknown"];
  const out = new Set<Ipv6Shape>();
  if (!isVerifiedTemplate(params)) out.add("unknown");
  const top = Object.keys(params);
  if (top.some((k) => !["enable_ipv6", "wan", "lan"].includes(k))) out.add("unknown");
  if (params.enable_ipv6 === false) out.add("off");
  else if (params.enable_ipv6 !== true) out.add("unknown");
  const wan = params.wan;
  if (wan !== undefined) {
    if (!isObj(wan)) return ["unknown"];
    if (Object.keys(wan).some((k) => !KNOWN_WAN.includes(k))) out.add("unknown"); // user_info too
    const dial = wan.dial_type;
    if (dial === "pppoev6") out.add("pppoev6");
    else if (dial === "dynamic_ipv6") out.add("dynamic-ipv6");
    else if (dial === "6to4") out.add("6to4");
    else if (dial === "bridge") out.add("bridge");
    else if (dial !== undefined) out.add("unknown");
    if ("get_addr_type" in wan)
      out.add(wan.get_addr_type === "auto" ? "get-addr-auto" : "get-addr-other");
    if ("enable_prefix_delegation" in wan) {
      out.add(wan.enable_prefix_delegation === true ? "pd-on" : "pd-off");
    }
    if ("enable_auto_dns" in wan) out.add(wan.enable_auto_dns === true ? "dns-auto" : "dns-manual");
    if ("ip_info" in wan) out.add("dns-manual");
    if ("enable_share_ipv4" in wan)
      out.add(wan.enable_share_ipv4 === true ? "sync-on" : "sync-off");
  }
  const lan = params.lan;
  if (lan !== undefined) {
    if (!isObj(lan)) return ["unknown"];
    if (Object.keys(lan).some((k) => k !== "assigned_type")) out.add("unknown");
    if ("assigned_type" in lan) {
      out.add(
        lan.assigned_type === "slaac" || lan.assigned_type === "dhcpv6"
          ? "assigned-verified"
          : "assigned-nd-proxy-rdnss",
      );
    }
  }
  return [...out];
}

export const weakIpv6Shapes = (params: unknown): Ipv6Shape[] =>
  ipv6Shapes(params).filter((s) => IPV6_SHAPE_GRADES[s] !== "m4-verified");

// The direction rule for an IPV6_SET revert (19 Dec 2026: turning IPv6 on took this line's
// IPv4 PPPoE offline; turning it off in the Deco app brought it back). A revert toward IPv6
// off may run on its own; a revert that would turn IPv6 ON (the forward write turned it off)
// never does: only the user's own Revert, after a confirm naming the outage.
// `current` (the Deco's latest read) counts too: an undo of an on -> on change sent
// while the Deco reports IPv6 off would turn it on just the same.
export const ipv6RevertTurnsOn = (
  forwardParams: unknown,
  snapshot: unknown,
  current?: unknown,
): boolean =>
  isObj(snapshot) &&
  snapshot.enable_ipv6 === true &&
  ((isObj(forwardParams) && forwardParams.enable_ipv6 === false) ||
    (isObj(current) && current.enable_ipv6 === false));

// Whether an IPV6_SET restore (lead requests and body) sends enable_ipv6: true.
export const ipv6RestoreSetsOn = (
  write: string,
  body: { params?: unknown } | undefined,
  lead: readonly { params?: unknown }[] | undefined,
): boolean =>
  write === "IPV6_SET" &&
  [...(lead ?? []), ...(body ? [body] : [])].some(
    (b) => isObj(b.params) && b.params.enable_ipv6 === true,
  );

// Why an automatic revert of an on -> off change was not sent (writes stop with it).
export const IPV6_NO_AUTO_ON =
  "IPv6 was turned off, and an automatic revert never turns IPv6 back on (turning it on took this line's internet down on 19 Dec 2026). Check the internet and IPv6 in the Deco app; turn IPv6 on there, or with Revert in the panel, only if you need it";
