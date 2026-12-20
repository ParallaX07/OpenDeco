// The IPv6 write bodies, in one place: the strict write-back builder (the
// live script) and the form builder (the service). Pure. Body source:
// docs/protocol/ipv6.md. Never invent fields, never echo read-only keys
// (ip_info.ip, lan.ip, lan.prefix, wan_version).

import type { WriteBody } from "../../deco/port.ts";
import { decodeText } from "../decode.ts";
import {
  ownLoginFields,
  VERIFIED_ASSIGNED_TYPES,
  type Ipv6Settings,
} from "../../../shared/schemas/ipv6.ts";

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
    if (!(VERIFIED_ASSIGNED_TYPES as readonly string[]).includes(lan.assigned_type)) {
      return no(`lan.assigned_type "${lan.assigned_type}" is not supported (slaac, dhcpv6)`);
    }
    params.lan = { assigned_type: lan.assigned_type };
  }
  return envelope(params, "on");
}

export type SetResult =
  | { ok: true; kind: "off" | "on"; bodies: WriteBody[] }
  | { ok: false; why: string };

// The bodies for a change made in the form, in the app's shape
// (docs/protocol/wan.md section 5.2; the app's the app A2/x2/y2/z2, Deco
// app 3.10.795). Same strictness as buildWritebackBody: only the keys the app sends for the
// type, never read-only keys, and credentials only the user typed. Every option has a body
// here; whether the gate sends it is the shape's grade (gate/ipv6Body.ts) and whether the user
// accepted untested settings. The bodies go IN ORDER inside ONE gate job.
//   dynamic_ipv6 (x2): get_addr_type, enable_auto_dns, ip_info{dns1,dns2} when manual,
//         enable_prefix_delegation, lan.assigned_type.
//   6to4 (y2): enable_auto_dns, ip_info when manual, lan.assigned_type.
//   pppoev6 (z2): as dynamic_ipv6 plus enable_share_ipv4; with it off, user_info with the
//         username and password base64 (z2's UserInfo goes through wq.a.z to the legacy
//         the app, whose Base64TypeAdapter encodes both; docs/protocol/ipv6.md): only the fields
//         that changed while the Deco already runs PPPoE with its own account (none: no
//         user_info), both when it comes from another type.
//   bridge (A2): nothing beyond dial_type.
//   off:  one {enable_ipv6:false}
//   on:   fw 1.8.2 on our M4 (on-read 2026-12-08, docs/capabilities.md) reports `lan` and no wan_version, which the app treats as
//         "older + lan" (PedroGrilo network.ts:251-252): first
//         {enable_ipv6:true, wan}, then the full {enable_ipv6:true, wan, lan}.
//         A read with wan_version >= 1 takes the single full body.
//   bridge: the same order, with an EMPTY `lan` object in the full body
//         ({enable_ipv6:true, wan:{dial_type:"bridge"}, lan:{}}): the app attaches `lan`
//         whenever the wan component is v2+, which our M4's app shows (wan.md 5.3).
// `base` is the read the form was based on (for wan_version); without it the
// M4 shape is assumed.
export function buildSetBody(d: Ipv6Settings, base?: unknown): SetResult {
  const no = (why: string): SetResult => ({ ok: false, why });
  const body = (params: Obj): WriteBody => ({ operation: "set", params });
  if (!d.enabled) return { ok: true, kind: "off", bodies: [body({ enable_ipv6: false })] };
  // Static IPv6 is not a type here: the app offers none (wan.md 5.1).
  let userInfo: Obj | undefined;
  if (d.connectionType === "pppoev6" && !d.syncIpv4Account) {
    const account = ownAccount(d, base);
    if (!account.ok) return no(account.why);
    userInfo = account.userInfo;
  }
  const v = isObj(base) ? base.wan_version : undefined;
  if (typeof v !== "undefined" && typeof v !== "number") return no("wan_version is not a number");
  const older = v === undefined || v < 1;
  if (d.connectionType === "bridge") {
    const wan = { dial_type: "bridge" };
    const full = body({ enable_ipv6: true, wan, lan: {} });
    return {
      ok: true,
      kind: "on",
      bodies: older ? [body({ enable_ipv6: true, wan }), full] : [full],
    };
  }
  if (!d.autoDns && !d.dns1) return no("manual DNS needs a primary DNS address");
  const wan: Obj = { dial_type: d.connectionType, enable_auto_dns: d.autoDns };
  if (d.connectionType !== "6to4") {
    wan.get_addr_type = d.getAddrType;
    wan.enable_prefix_delegation = d.prefixDelegation;
  }
  if (!d.autoDns) wan.ip_info = { dns1: d.dns1, dns2: d.dns2 };
  if (d.connectionType === "pppoev6") {
    wan.enable_share_ipv4 = d.syncIpv4Account;
    if (userInfo) wan.user_info = userInfo;
  }
  const full = body({ enable_ipv6: true, wan, lan: { assigned_type: d.assignedType } });
  return {
    ok: true,
    kind: "on",
    bodies: older ? [body({ enable_ipv6: true, wan }), full] : [full],
  };
}

const b64 = (text: string) => Buffer.from(text, "utf8").toString("base64");

// Whether `base` is the Deco running PPPoE IPv6 with its own account (Sync IPv4 Account off).
export function runsOwnAccount(base: unknown): boolean {
  if (!isObj(base) || base.enable_ipv6 !== true || !isObj(base.wan)) return false;
  return base.wan.dial_type === "pppoev6" && base.wan.enable_share_ipv4 === false;
}

// The user_info of a PPPoE IPv6 change with its own account, the way the app's z2 builds it:
// from that same state only what changed (undefined: nothing), from any other state both
// fields, which the user must have typed. The password is never read, so it counts as
// changed only when typed.
function ownAccount(
  d: Ipv6Settings,
  base: unknown,
): { ok: true; userInfo: Obj | undefined } | { ok: false; why: string } {
  if (d.username === "") return { ok: false, why: "Enter the PPPoE Username" };
  if (runsOwnAccount(base)) {
    const was = decodeText(
      (base as { wan: { user_info?: { username?: string } } }).wan.user_info?.username,
    );
    const send = ownLoginFields(d, { username: was });
    const info: Obj = {};
    if (send.username) info.username = b64(d.username);
    if (send.password) info.password = b64(d.password);
    return { ok: true, userInfo: Object.keys(info).length > 0 ? info : undefined };
  }
  if (d.password === "") {
    return { ok: false, why: "Enter the PPPoE Password: the Deco has none for IPv6 yet" };
  }
  return { ok: true, userInfo: { username: b64(d.username), password: b64(d.password) } };
}
