// IPV4_SET (0x4005) carries every IPv4 Internet Connection setting, so the
// gate checks the body itself (docs/protocol/wan.md section 1.5) and grades each
// shape on its own, as it does for WIRELESS_SET. Every template is the Deco app's
// own per-type body, app-derived (3.10.795), never run on any Deco. A body is
// accepted only when it is one of these whole templates (nothing is matched key by key):
//   ping     {wan: {enable_ping}}                    Ignore Ping from WAN
//   dynamic  {wan: {dial_type: dynamic_ip, [support_mtu_size], enable_auto_dns,
//             mtu_size, [ip_info: {dns1, [dns2]}  only while enable_auto_dns is false]}}
//   pppoe    the same keys with dial_type pppoe (never user_info: the account is
//            not written by the panel; never service_info either: the app adds it only
//            when its PPPOE_SERVICE component is present, which our fixture cannot tell,
//            so the panel sends the app's body minus it, as wan.md 1.5 recommends)
//   static   {wan: {dial_type: static_ip, [support_mtu_size], mtu_size,
//             ip_info: {ip, mask, gateway, dns1, [dns2]}}}
// The rollback restore is the same template built from the snapshot. Anything
// else is refused as "unknown": a lan or service_info key, ip_info.mac, the
// whole IPV4_GET echoed back, a partial type body, a ping mixed with other keys,
// the L2TP / PPTP / DS-Lite / V6 Plus / MAP-E types (no body source), user_info.
// A change of connection type is detected against the Deco's own read in
// checkIpv4State (the body alone cannot show it). Pure.

import { MTU_MIN, dnsProblem, mtuMax, staticWanProblem } from "../../shared/schemas/ipv4.ts";
import type { Grade } from "../deco/registry.ts";

// Promote a shape here only with the evidence in docs/capabilities.md. The registry
// entry is m4-verified since the first one; the policy, the job's state check and the
// port each check the shape grade too, so the entry grade alone lets nothing through.
// ping: m4-verified 2026-12-19 (jobs 52-54: written back, flipped true->false, restored;
// PPPoE online and the account unchanged throughout).
// type-pppoe and dns: m4-verified 2026-12-19. Job 55 was a PPPoE write-back (the whole
// type body with the current values), kept. Job 56 set Manual DNS on PPPoE (read back
// false); job 57 was the automatic Revert, the same body from the snapshot, which put
// Auto DNS back (read back true). Both on the test M4 over Ethernet, PPPoE online throughout.
// mtu, the other types and static-address have never run on any Deco.
export type Ipv4Shape =
  | "ping"
  | "type-dynamic"
  | "type-static"
  | "type-pppoe"
  | "mtu"
  | "dns"
  | "static-address"
  // Never allowed, whatever the grade or flag: the type changes (only the
  // state check can see it).
  | "type-change";
export const IPV4_SHAPE_GRADES: Readonly<Record<Ipv4Shape, Grade>> = {
  ping: "m4-verified",
  "type-dynamic": "inferred",
  "type-static": "inferred",
  "type-pppoe": "m4-verified",
  mtu: "inferred",
  dns: "m4-verified",
  "static-address": "inferred",
  "type-change": "rejected",
};

// A body alone cannot show whether its MTU differs from the Deco's (a PPPoE body always
// carries mtu_size), so the body-only checks (policy, port) leave `mtu` out of the
// grade check and checkIpv4State, which holds the fresh read, adds it back only when
// the value really changes. The port refuses an IPV4_SET the state check did not mark
// (stateMark.ts).
export const weakIpv4Shapes = (shapes: readonly Ipv4Shape[]): Ipv4Shape[] =>
  shapes.filter((x) => x !== "mtu" && IPV4_SHAPE_GRADES[x] !== "m4-verified");

export type Ipv4Class = { kind: "ok"; shapes: Ipv4Shape[] } | { kind: "refused"; why: string };

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);
const refused = (why: string): Ipv4Class => ({ kind: "refused", why });
const unknown = (why: string) => refused(`unknown body: ${why}`);
const keysOf = (o: Obj) => Object.keys(o);
const within = (o: Obj, allowed: readonly string[]) => keysOf(o).every((k) => allowed.includes(k));

const isIpv4 = (v: unknown) =>
  typeof v === "string" &&
  /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.test(v) &&
  v.split(".").every((n) => Number(n) <= 255);

export function classifyIpv4Params(params: unknown): Ipv4Class {
  if (!isObj(params) || keysOf(params).length !== 1 || !isObj(params.wan)) {
    return unknown("only a {wan: {...}} body may be sent (never lan or the whole read)");
  }
  const wan = params.wan;
  if (keysOf(wan).length === 0) return unknown("no wan keys");
  if ("enable_ping" in wan) {
    return keysOf(wan).length === 1 && typeof wan.enable_ping === "boolean"
      ? { kind: "ok", shapes: ["ping"] }
      : unknown("enable_ping is sent on its own, as a boolean");
  }
  const dial = wan.dial_type;
  if (dial === undefined) return unknown("a type body carries dial_type (never a partial)");
  if (dial !== "dynamic_ip" && dial !== "static_ip" && dial !== "pppoe") {
    return refused("this connection type has no known body");
  }
  const isStatic = dial === "static_ip";
  const allowed = [
    "dial_type",
    "support_mtu_size",
    "mtu_size",
    "ip_info",
    ...(isStatic ? [] : ["enable_auto_dns"]),
  ];
  if (!within(wan, allowed)) return unknown(`keys the ${dial} body does not carry`);
  if ("support_mtu_size" in wan && typeof wan.support_mtu_size !== "boolean") {
    return unknown("support_mtu_size is a boolean");
  }
  const max = mtuMax(dial);
  const m = wan.mtu_size;
  if (typeof m !== "number" || !Number.isInteger(m) || m < MTU_MIN || m > max) {
    return refused(`mtu_size is an integer from ${MTU_MIN} to ${max}`);
  }
  const shapes = new Set<Ipv4Shape>([
    dial === "dynamic_ip" ? "type-dynamic" : dial === "pppoe" ? "type-pppoe" : "type-static",
    "mtu",
  ]);
  const ip = wan.ip_info;
  const dnsOk = (o: Obj) => {
    if (!isIpv4(o.dns1) || dnsProblem(o.dns1 as string)) return false;
    return !("dns2" in o) || o.dns2 === "" || (isIpv4(o.dns2) && !dnsProblem(o.dns2 as string));
  };
  if (isStatic) {
    if (!isObj(ip) || !within(ip, ["ip", "mask", "gateway", "dns1", "dns2"])) {
      return unknown("a static body carries ip_info with ip, mask, gateway and dns only");
    }
    if (!["ip", "mask", "gateway"].every((k) => isIpv4(ip[k])) || !dnsOk(ip)) {
      return refused("ip_info holds an address that is not IPv4");
    }
    const why = staticWanProblem(ip.ip as string, ip.mask as string, ip.gateway as string);
    if (why) return refused(`static address refused: ${why}`);
    shapes.add("static-address");
    shapes.add("dns");
  } else {
    const auto = wan.enable_auto_dns;
    if (typeof auto !== "boolean") return unknown("enable_auto_dns is a boolean and is required");
    if (auto) {
      if ("ip_info" in wan) return unknown("DNS is sent with auto DNS off only");
    } else {
      if (!isObj(ip) || !within(ip, ["dns1", "dns2"]) || !dnsOk(ip)) {
        return unknown("manual DNS carries ip_info with dns1 and dns2 only");
      }
      shapes.add("dns");
    }
  }
  return { kind: "ok", shapes: [...shapes] };
}

// The same body against the Deco's own fresh reads: a connection-type change is
// never sent, and a static address may not sit in the Deco's LAN subnet.
export function checkIpv4State(
  params: unknown,
  ipv4Read: unknown,
  lanRead: unknown,
): { ok: true; shapes: Ipv4Shape[] } | { ok: false; why: string } {
  const cls = classifyIpv4Params(params);
  if (cls.kind === "refused") return { ok: false, why: cls.why };
  const wan = (params as { wan: Obj }).wan;
  if ("dial_type" in wan) {
    const now = isObj(ipv4Read) && isObj(ipv4Read.wan) ? ipv4Read.wan.dial_type : undefined;
    if (now !== wan.dial_type) {
      return {
        ok: false,
        why: `shape type-change is refused: a change of connection type (${String(now)} to ${String(wan.dial_type)}) is not sent`,
      };
    }
  }
  // An unchanged MTU is no MTU change: only a different (or unreported) value is the `mtu` shape.
  const wasMtu = isObj(ipv4Read) && isObj(ipv4Read.wan) ? ipv4Read.wan.mtu_size : undefined;
  const shapes = cls.shapes.filter((x) => x !== "mtu" || wasMtu !== wan.mtu_size);
  const lan = isObj(lanRead) && isObj(lanRead.lan_ip) ? lanRead.lan_ip : undefined;
  const lanNet =
    lan && typeof lan.ip === "string" && typeof lan.mask === "string"
      ? { ip: lan.ip, mask: lan.mask }
      : undefined;
  // A DNS server inside the LAN subnet (Manual DNS or Static IP's own).
  if (isObj(wan.ip_info)) {
    for (const k of ["dns1", "dns2"]) {
      const v = wan.ip_info[k];
      const why = typeof v === "string" && v !== "" ? dnsProblem(v, lanNet) : null;
      if (why) return { ok: false, why: `${k}: ${why}` };
    }
  }
  if (wan.dial_type === "static_ip") {
    const ip = wan.ip_info as Obj;
    const why = staticWanProblem(ip.ip as string, ip.mask as string, ip.gateway as string, lanNet);
    if (why) return { ok: false, why: `static address refused: ${why}` };
  }
  return { ok: true, shapes };
}

// Paths a rollback precondition skips: while the write left auto DNS on,
// `ip_info.*` is ISP-assigned (it changes on its own), so a restore that names
// it (Manual DNS coming back) is verified after, not held before.
export function ipv4SkipsPrecondition(forward: unknown): (path: string) => boolean {
  const wan = isObj(forward) && isObj(forward.wan) ? forward.wan : undefined;
  const ownsDns = wan?.dial_type === "static_ip" || wan?.enable_auto_dns === false;
  return (path) => !ownsDns && path.startsWith("wan.ip_info.");
}
