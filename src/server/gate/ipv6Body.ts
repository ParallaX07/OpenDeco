// IPV6_SET (0x4007) is m4-verified only for the shapes in docs/capabilities.md
// (jobs 5-13: off; PPPoE + Sync IPv4 Account, Auto address, Prefix Delegation
// on, auto DNS; Assigned Type slaac / dhcpv6). The gate reads the shapes off
// the body and refuses any below m4-verified unless it allows unverified (scripts) or the
// user accepted untested settings (the panel, IPV6_SET only). Two kinds of "not verified":
//   "not-template": inside the app's own bodies, but not one of the whole bodies that ran on
//     the M4. Lifted like any untested shape.
//   "outside-apk": keys or values the app never sends (ipv6ApkProblem). Graded rejected and
//     never lifted: the policy and the port refuse it whatever the caller allows. Pure.

import type { Grade } from "../deco/registry.ts";
import { ASSIGNED_TYPES, DIAL_TYPES, GET_ADDR_TYPES } from "../../shared/schemas/ipv6.ts";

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
  | "own-account" // wan.user_info: PPPoE IPv6 username and/or password, base64
  | "assigned-verified" // slaac, dhcpv6
  | "assigned-nd-proxy-rdnss"
  | "not-template"
  | "outside-apk";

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
  "own-account": "inferred",
  "assigned-verified": "m4-verified",
  "assigned-nd-proxy-rdnss": "inferred",
  "not-template": "inferred",
  // Never promoted: no source sends such a body.
  "outside-apk": "rejected",
};

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);
const oneOf = (list: readonly string[], v: unknown) => typeof v === "string" && list.includes(v);

const sameKeys = (o: Obj, keys: readonly string[]) =>
  Object.keys(o).length === keys.length && keys.every((k) => Object.hasOwn(o, k));

// The wan keys the app sends per connection type (Deco app 3.10.795,
// the app x2 :1205, y2 :1221, z2 :1233, A2 :1301; docs/protocol/ipv6.md).
const WAN_KEYS: Readonly<Record<(typeof DIAL_TYPES)[number], readonly string[]>> = {
  dynamic_ipv6: [
    "dial_type",
    "get_addr_type",
    "enable_auto_dns",
    "ip_info",
    "enable_prefix_delegation",
  ],
  pppoev6: [
    "dial_type",
    "get_addr_type",
    "enable_auto_dns",
    "ip_info",
    "enable_prefix_delegation",
    "enable_share_ipv4",
    "user_info",
  ],
  "6to4": ["dial_type", "enable_auto_dns", "ip_info"],
  bridge: ["dial_type"],
};
// Base64TypeAdapter.read's pattern (app-dex6 libtpnetwork/mesh/repository/bo).
const APP_BASE64 = /^([A-Za-z0-9+/]{4})*([A-Za-z0-9+/]{4}|[A-Za-z0-9+/]{3}=|[A-Za-z0-9+/]{2}==)$/;
const WAN_BOOLS = ["enable_auto_dns", "enable_prefix_delegation", "enable_share_ipv4"];

// Why an IPV6_SET body is not one the app could send, or null when it is: off is exactly
// {enable_ipv6:false}; on is {enable_ipv6:true, wan, lan?} with the type's wan keys,
// ip_info only {dns1, dns2} (strings, only with manual DNS), user_info only {username,
// password} (strings, at least one, only for PPPoE with Sync IPv4 Account off), lan {} or
// {assigned_type}, and the app's own values for dial_type, get_addr_type and assigned_type.
export function ipv6ApkProblem(params: unknown): string | null {
  if (!isObj(params)) return "params is not an object";
  const top = Object.keys(params).filter((k) => !["enable_ipv6", "wan", "lan"].includes(k));
  if (top.length > 0) return `keys the app never sends: ${top.join(", ")}`;
  if (params.enable_ipv6 === false) {
    return Object.keys(params).length === 1 ? null : "an off body carries more than enable_ipv6";
  }
  if (params.enable_ipv6 !== true) return "enable_ipv6 is not a boolean";
  const { wan, lan } = params;
  if (!isObj(wan)) return "an on body needs a wan object";
  if (!oneOf(DIAL_TYPES, wan.dial_type)) return "wan.dial_type is not one the app offers";
  const allowed = WAN_KEYS[wan.dial_type as (typeof DIAL_TYPES)[number]];
  const extra = Object.keys(wan).filter((k) => !allowed.includes(k));
  if (extra.length > 0) {
    return `wan keys the app never sends for ${String(wan.dial_type)}: ${extra.join(", ")}`;
  }
  // The keys the app always sends for the type (x2/y2/z2 set them unconditionally; bridge
  // sends only its type). Prefix Delegation and lan are optional (sent on v2 firmware only).
  const dial = wan.dial_type as (typeof DIAL_TYPES)[number];
  const required = [
    ...(dial === "bridge" ? [] : ["enable_auto_dns"]),
    ...(dial === "dynamic_ipv6" || dial === "pppoev6" ? ["get_addr_type"] : []),
    ...(dial === "pppoev6" ? ["enable_share_ipv4"] : []),
  ];
  const missing = required.filter((k) => !(k in wan));
  if (missing.length > 0) return `wan keys the app always sends are missing: ${missing.join(", ")}`;
  for (const k of WAN_BOOLS) {
    if (k in wan && typeof wan[k] !== "boolean") return `wan.${k} is not a boolean`;
  }
  // ip_info goes with manual DNS, and manual DNS always carries it.
  if (wan.enable_auto_dns === false && !("ip_info" in wan)) {
    return "manual DNS without wan.ip_info";
  }
  if ("get_addr_type" in wan && !oneOf(GET_ADDR_TYPES, wan.get_addr_type)) {
    return "wan.get_addr_type is not one the app offers";
  }
  if ("ip_info" in wan) {
    const ip = wan.ip_info;
    if (wan.enable_auto_dns !== false) return "wan.ip_info is sent only with manual DNS";
    if (!isObj(ip) || Object.keys(ip).some((k) => k !== "dns1" && k !== "dns2")) {
      return "wan.ip_info may hold only dns1 and dns2";
    }
    if (Object.values(ip).some((v) => typeof v !== "string")) {
      return "wan.ip_info values are not strings";
    }
  }
  if ("user_info" in wan) {
    const u = wan.user_info;
    if (wan.enable_share_ipv4 !== false) {
      return "wan.user_info is sent only with Sync IPv4 Account off";
    }
    if (
      !isObj(u) ||
      Object.keys(u).length === 0 ||
      Object.entries(u).some(
        ([k, v]) => (k !== "username" && k !== "password") || typeof v !== "string",
      )
    ) {
      return "wan.user_info may hold only a username and a password (strings)";
    }
    // The app's Base64TypeAdapter always encodes them: plain text is not the app's body.
    if (Object.values(u).some((v) => !APP_BASE64.test(v as string))) {
      return "wan.user_info values are not base64";
    }
  }
  if (lan !== undefined) {
    if (!isObj(lan)) return "lan is not an object";
    const keys = Object.keys(lan);
    if (keys.length > 1 || (keys.length === 1 && keys[0] !== "assigned_type")) {
      return "lan may hold only assigned_type";
    }
    if (keys.length === 1 && !oneOf(ASSIGNED_TYPES, lan.assigned_type)) {
      return "lan.assigned_type is not one the app offers";
    }
  }
  return null;
}

// The whole bodies that ran on the M4 (docs/capabilities.md): off, and on as the
// app's `{enable_ipv6, wan}` and/or `{enable_ipv6, wan, lan}` for PPPoE + Sync
// IPv4 Account, Auto address, PD on, auto DNS, Assigned Type slaac or dhcpv6.
// A body that is not exactly one of these is "not-template", whatever its keys grade.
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

// The body's shapes. A body outside the app's template is only "outside-apk": nothing
// else about it is worth grading.
export function ipv6Shapes(params: unknown): Ipv6Shape[] {
  if (ipv6ApkProblem(params) !== null || !isObj(params)) return ["outside-apk"];
  const out = new Set<Ipv6Shape>();
  if (!isVerifiedTemplate(params)) out.add("not-template");
  if (params.enable_ipv6 === false) out.add("off");
  const wan = params.wan;
  if (isObj(wan)) {
    const dial = wan.dial_type;
    if (dial === "pppoev6") out.add("pppoev6");
    else if (dial === "dynamic_ipv6") out.add("dynamic-ipv6");
    else if (dial === "6to4") out.add("6to4");
    else if (dial === "bridge") out.add("bridge");
    if ("get_addr_type" in wan)
      out.add(wan.get_addr_type === "auto" ? "get-addr-auto" : "get-addr-other");
    if ("enable_prefix_delegation" in wan) {
      out.add(wan.enable_prefix_delegation === true ? "pd-on" : "pd-off");
    }
    if ("enable_auto_dns" in wan) out.add(wan.enable_auto_dns === true ? "dns-auto" : "dns-manual");
    if ("ip_info" in wan) out.add("dns-manual");
    if ("enable_share_ipv4" in wan)
      out.add(wan.enable_share_ipv4 === true ? "sync-on" : "sync-off");
    if ("user_info" in wan) out.add("own-account");
  }
  const lan = params.lan;
  if (isObj(lan) && "assigned_type" in lan) {
    out.add(
      lan.assigned_type === "slaac" || lan.assigned_type === "dhcpv6"
        ? "assigned-verified"
        : "assigned-nd-proxy-rdnss",
    );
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
