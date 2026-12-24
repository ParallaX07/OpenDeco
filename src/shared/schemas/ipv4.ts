import { z } from "zod";
import { jobStartedSchema } from "./ipv6.ts";
import { PPPOE_FIELD_MAX } from "./pppoe.ts";

// IPv4 (Internet Connection -> IPv4): the IPV4_GET read, the status view, the
// Internet Settings form and the Ignore Ping toggle. Wire values, bodies and
// sources: docs/protocol/wan.md. Router bodies parse loose (unknown keys survive).

// Typed confirmation word of IPV4_SET (registry confirmWord).
export const IPV4_CONFIRM = "wan";

// The three types with a body source. The M4's app lists five more
// (docs/protocol/wan.md 1.4); the panel only labels them.
export const IPV4_TYPES = ["dynamic_ip", "static_ip", "pppoe"] as const;
export type Ipv4Type = (typeof IPV4_TYPES)[number];
export const IPV4_TYPE_LABELS: Record<string, string> = {
  dynamic_ip: "Dynamic IP",
  static_ip: "Static IP",
  pppoe: "PPPoE",
  l2tp: "L2TP",
  pptp: "PPTP",
  dslite: "DS-Lite",
  v6_plus: "V6 Plus",
  ocn: "MAP-E(OCN)",
};
// Offered by the M4's app, shown read-only. Wire strings are inferred.
export const IPV4_READONLY_TYPES = ["l2tp", "pptp", "dslite", "v6_plus", "ocn"] as const;

export const MTU_MIN = 576;
export const mtuMax = (t: Ipv4Type) => (t === "pppoe" ? 1492 : 1500);
export { PPPOE_FIELD_MAX } from "./pppoe.ts";

const ipInfo = z.looseObject({
  ip: z.string().optional(),
  mask: z.string().optional(),
  gateway: z.string().optional(),
  dns1: z.string().optional(),
  dns2: z.string().optional(),
});

// 0x4004. The read has no password key; the username is plain text on the M4.
export const ipv4ReadSchema = z.looseObject({
  wan: z
    .looseObject({
      dial_type: z.string().optional(),
      enable_ping: z.boolean().optional(),
      support_mtu_size: z.boolean().optional(),
      mtu_size: z.number().optional(),
      enable_auto_dns: z.boolean().optional(),
      user_info: z.looseObject({ username: z.string().optional() }).optional(),
      service_info: z
        .looseObject({
          enable: z.boolean().optional(),
          service_name: z.string().optional(),
          server_name: z.string().optional(),
        })
        .optional()
        .catch(undefined),
      ip_info: ipInfo.optional(),
    })
    .optional(),
});
export type Ipv4Read = z.infer<typeof ipv4ReadSchema>;

const isIpv4 = (v: string) => z.ipv4().safeParse(v).success;
const toInt = (a: string) => a.split(".").reduce((n, p) => n * 256 + Number(p), 0) >>> 0;
const fromMask = (mask: string): number | null => {
  const m = toInt(mask);
  for (let n = 1; n <= 32; n++) if (m === (0xffffffff << (32 - n)) >>> 0) return n;
  return null;
};

// Static WAN address rules, in the form schema and again in the gate (which adds
// the LAN subnet from its own LAN_IP_GET read). Returns why it is refused, or null.
// ceiling: /31 and /32 are refused, not because the Deco cannot hold them but
// because no body shape for them has been seen; revisit with a live read of one.
export function staticWanProblem(
  ip: string,
  mask: string,
  gateway: string,
  lan?: { ip: string; mask: string },
): string | null {
  if (![ip, mask, gateway].every(isIpv4)) return "the address, mask and gateway must be IPv4";
  const prefix = fromMask(mask);
  if (prefix === null) return "the Subnet Mask is not a valid mask";
  if (prefix > 30 || prefix < 1) return "the Subnet Mask must be between /1 and /30";
  const m = toInt(mask);
  const net = (toInt(ip) & m) >>> 0;
  const bcast = (net | (~m >>> 0)) >>> 0;
  if (toInt(ip) === net || toInt(ip) === bcast) {
    return "the IP Address is the network or broadcast address of its subnet";
  }
  if (toInt(ip) === toInt(gateway)) return "the Default Gateway is the same as the IP Address";
  if ((toInt(gateway) & m) >>> 0 !== net) {
    return "the Default Gateway is not in the same subnet as the IP Address";
  }
  if (toInt(gateway) === net || toInt(gateway) === bcast) {
    return "the Default Gateway is the network or broadcast address of the subnet";
  }
  if (lan && isIpv4(lan.ip) && isIpv4(lan.mask)) {
    const lm = toInt(lan.mask);
    if ((toInt(ip) & lm) >>> 0 === (toInt(lan.ip) & lm) >>> 0) {
      return "the IP Address is inside the LAN subnet";
    }
  }
  return null;
}

// Why a DNS server address is refused, or null. Never a DNS server: 0.0.0.0,
// 255.255.255.255, multicast (224/4) and loopback (127/8); and, when the Deco's
// LAN is known (the gate passes it), anything inside the LAN subnet, the Deco's
// own LAN IP included. Other private ranges are allowed: a Pi-hole or resolver
// on another private subnet is legitimate.
export function dnsProblem(dns: string, lan?: { ip: string; mask: string }): string | null {
  if (!isIpv4(dns)) return "the DNS server must be an IPv4 address";
  const n = toInt(dns);
  if (n === 0 || n === 0xffffffff) return `${dns} cannot be a DNS server`;
  if (n >>> 24 === 127) return "a loopback address cannot be a DNS server";
  if (n >>> 28 === 0xe) return "a multicast address cannot be a DNS server";
  if (lan && isIpv4(lan.ip) && isIpv4(lan.mask)) {
    const lm = toInt(lan.mask);
    if ((n & lm) >>> 0 === (toInt(lan.ip) & lm) >>> 0) {
      return "a DNS server inside the LAN subnet (the Deco itself included) is refused";
    }
  }
  return null;
}

// The Internet Settings form. `password` is write-only: never filled in from a read.
export const ipv4SettingsShape = z.object({
  connectionType: z.enum(IPV4_TYPES, "Pick a connection type"),
  // Static IP.
  ip: z.string().trim(),
  mask: z.string().trim(),
  gateway: z.string().trim(),
  // Dynamic IP and PPPoE; Static IP always has its own DNS.
  autoDns: z.boolean(),
  dns1: z.string().trim(),
  dns2: z.string().trim(),
  mtu: z.number("MTU Size is a number").int("MTU Size is a whole number"),
  // PPPoE.
  username: z.string().trim().max(PPPOE_FIELD_MAX),
  password: z.string().max(PPPOE_FIELD_MAX),
});
export type Ipv4Settings = z.infer<typeof ipv4SettingsShape>;

export const ipv4SettingsSchema = ipv4SettingsShape.superRefine((v, ctx) => {
  const bad = (path: string, message: string) =>
    ctx.addIssue({ code: "custom", path: [path], message });
  const max = mtuMax(v.connectionType);
  if (v.mtu < MTU_MIN || v.mtu > max) bad("mtu", `MTU Size is ${MTU_MIN} to ${max}`);
  if (v.connectionType === "static_ip") {
    if (!isIpv4(v.ip)) bad("ip", "Enter the IP Address as four numbers, like 192.0.2.10");
    if (!isIpv4(v.mask)) bad("mask", "Enter a valid Subnet Mask");
    if (!isIpv4(v.gateway)) bad("gateway", "Enter the Default Gateway as an IPv4 address");
    if ([v.ip, v.mask, v.gateway].every(isIpv4)) {
      const why = staticWanProblem(v.ip, v.mask, v.gateway);
      if (why) bad(why.includes("Mask") ? "mask" : why.includes("Gateway") ? "gateway" : "ip", why);
    }
  }
  if (v.connectionType === "pppoe" && v.username === "") bad("username", "Enter the Username");
  if (v.connectionType === "static_ip" || !v.autoDns) {
    if (!isIpv4(v.dns1)) bad("dns1", "Enter the Primary DNS as an IPv4 address");
    else if (dnsProblem(v.dns1)) bad("dns1", dnsProblem(v.dns1)!);
    if (v.dns2 !== "" && !isIpv4(v.dns2)) bad("dns2", "The Secondary DNS is not an IPv4 address");
    else if (v.dns2 !== "" && dnsProblem(v.dns2)) bad("dns2", dnsProblem(v.dns2)!);
  }
});

// GET /api/ipv4
export const ipv4ViewSchema = z.object({
  readAt: z.number().int(),
  stale: z.boolean(),
  refreshing: z.boolean().optional(),
  // Whether the server would send an IPv4 write now, and why not: unverified and
  // not-enabled shapes are refused, whatever the form says.
  // Per screen, because the grade is per body shape (Ignore Ping is verified, the form is not).
  writable: z.object({
    ping: z.object({ ok: z.boolean(), reason: z.string().nullable() }),
    settings: z.object({ ok: z.boolean(), reason: z.string().nullable() }),
    // MTU Size is graded apart: a PPPoE body always carries it.
    mtu: z.object({ ok: z.boolean(), reason: z.string().nullable() }),
  }),
  // `enable_ping`: true is "Ignore Ping from WAN" on.
  ignorePing: z.boolean().nullable(),
  status: z.object({
    connectionType: z.string().nullable(),
    ip: z.string().nullable(),
    mask: z.string().nullable(),
    gateway: z.string().nullable(),
    dns1: z.string().nullable(),
    dns2: z.string().nullable(),
  }),
  // Null when the read holds a type the form cannot show; `settingsNote` says why.
  // Never carries the password.
  settings: ipv4SettingsShape.omit({ password: true }).nullable(),
  settingsNote: z.string().nullable(),
  // PPPoE's Service Name and Access Concentrator Name, view only. Null when not PPPoE or not
  // reported; empty names when the Deco has none.
  pppoeService: z
    .object({ enabled: z.boolean(), serviceName: z.string(), concentratorName: z.string() })
    .nullable(),
  // PPPoE only: the IPv6 connection reuses this account (Sync IPv4 Account on).
  ipv6FollowsAccount: z.boolean(),
  // A hash of the settings this view shows; echoed back by the form.
  version: z.string(),
});
export type Ipv4View = z.infer<typeof ipv4ViewSchema>;

// POST /api/ipv4/save
export const ipv4SaveRequestSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("ping"),
    ignorePing: z.boolean(),
    version: z.string(),
    confirm: z.string(),
  }),
  z.object({
    kind: z.literal("settings"),
    settings: ipv4SettingsSchema,
    version: z.string(),
    confirm: z.string(),
  }),
]);
export type Ipv4SaveRequest = z.infer<typeof ipv4SaveRequestSchema>;
export { jobStartedSchema };

// What the typed-confirmation dialog lists: exactly what will be sent.
export function ipv4Summary(s: Ipv4Settings): { label: string; value: string }[] {
  const rows = [{ label: "Internet Connection Type", value: IPV4_TYPE_LABELS[s.connectionType]! }];
  if (s.connectionType === "static_ip") {
    rows.push(
      { label: "IP Address", value: s.ip },
      { label: "Subnet Mask", value: s.mask },
      { label: "Default Gateway", value: s.gateway },
    );
  }
  if (s.connectionType === "pppoe") rows.push({ label: "Username", value: s.username });
  const dns =
    s.connectionType !== "static_ip" && s.autoDns
      ? "Auto"
      : [s.dns1, s.dns2].filter(Boolean).join(", ");
  rows.push({ label: "DNS Address", value: dns }, { label: "MTU Size", value: String(s.mtu) });
  return rows;
}
