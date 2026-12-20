import { z } from "zod";

// IPv6 (Advanced -> IPv6): the IPV6_GET read, the status view, the settings
// form and the IPv6 firewall list. Wire values and app labels:
// docs/protocol/ipv6.md. Router bodies parse loose (unknown keys survive).

// Typed confirmation words (registry confirmWord of the two writes).
export const IPV6_CONFIRM = "ipv6";
export const IPV6_FIREWALL_CONFIRM = "ipv6-firewall";

// What the panel says around turning IPv6 on or off. Turning it on took this line's
// IPv4 PPPoE offline on 19 Dec 2026, so the panel watches every IPv6 change and an
// automatic revert only ever goes towards IPv6 off.
export const IPV6_ON_WARNING =
  "Turning IPv6 on took this line's internet down on 19 Dec 2026. After the change the panel checks the internet; if it does not come back, the panel turns IPv6 off again.";
export const IPV6_OFF_NOTE =
  "If the internet drops after turning IPv6 off, the panel does not turn IPv6 back on by itself: writes stop and you check the Deco app.";
export const IPV6_REVERT_ON_WARNING =
  "Reverting turns IPv6 back on. Turning IPv6 on took this line's internet down on 19 Dec 2026. Keep the Deco app ready on a phone.";

export const DIAL_TYPES = ["dynamic_ipv6", "pppoev6", "6to4", "bridge"] as const;
export const GET_ADDR_TYPES = ["auto", "stateful", "stateless", "non_address"] as const;
export const ASSIGNED_TYPES = ["nd_proxy", "slaac", "dhcpv6", "rdnss"] as const;
// What is m4-verified (IPV6_SET jobs 5-13: PPPoE + Sync IPv4 Account, Auto
// address, prefix delegation on, auto DNS, Assigned Type slaac / dhcpv6). The
// other options have a body (docs/protocol/wan.md section 5, app-derived) that
// the gate refuses below m4-verified (gate/ipv6Body.ts), so the form disables
// them with NOT_VERIFIED_HINT. ceiling: widen a list here and in
// IPV6_SHAPE_GRADES only after that shape has run on the M4 and been recorded
// in docs/capabilities.md.
export const VERIFIED_DIAL_TYPES: readonly (typeof DIAL_TYPES)[number][] = ["pppoev6"];
export const VERIFIED_GET_ADDR_TYPES: readonly (typeof GET_ADDR_TYPES)[number][] = ["auto"];
export const VERIFIED_ASSIGNED_TYPES: readonly (typeof ASSIGNED_TYPES)[number][] = [
  "slaac",
  "dhcpv6",
];
// No body source at all (Static IP, Sync IPv4 Account off with its own account).
export const UNSUPPORTED_HINT = "Not supported yet";
export const NOT_VERIFIED_HINT = "Not verified on this Deco yet";

export const DIAL_TYPE_LABELS: Record<(typeof DIAL_TYPES)[number], string> = {
  dynamic_ipv6: "Dynamic IP",
  pppoev6: "PPPoE",
  "6to4": "6to4 Tunnel",
  bridge: "Bridge",
};
export const GET_ADDR_LABELS: Record<(typeof GET_ADDR_TYPES)[number], string> = {
  auto: "Auto",
  stateful: "Stateful (DHCPv6)",
  stateless: "Stateless (SLAAC)",
  non_address: "Non-Address (prefix only)",
};
// "slaac" = SLAAC+Stateless DHCP is inferred by elimination (docs/protocol/ipv6.md).
export const ASSIGNED_LABELS: Record<(typeof ASSIGNED_TYPES)[number], string> = {
  nd_proxy: "ND proxy",
  slaac: "SLAAC+Stateless DHCP",
  dhcpv6: "DHCPv6",
  rdnss: "SLAAC+RDNSS",
};

const text = z.union([z.string(), z.number()]);
const wanIpInfo = z.looseObject({
  ip: z.string().optional(),
  dns1: z.string().optional(),
  dns2: z.string().optional(),
});

// 0x4006. Off answers exactly {enable_ipv6:false}.
export const ipv6ReadSchema = z.looseObject({
  enable_ipv6: z.boolean(),
  wan_version: z.number().optional(),
  wan: z
    .looseObject({
      dial_type: z.string().optional(),
      get_addr_type: z.string().optional(),
      enable_prefix_delegation: z.boolean().optional(),
      enable_auto_dns: z.boolean().optional(),
      enable_share_ipv4: z.boolean().optional(),
      ip_info: wanIpInfo.optional(),
    })
    .optional(),
  lan: z
    .looseObject({
      assigned_type: z.string().optional(),
      ip: z.string().optional(),
      prefix: text.optional(),
    })
    .optional(),
});
export type Ipv6Read = z.infer<typeof ipv6ReadSchema>;

// The settings form. `enabled` off hides the rest.
export const ipv6SettingsShape = z.object({
  enabled: z.boolean(),
  connectionType: z.enum(DIAL_TYPES, "Pick a connection type"),
  // PPPoE only: reuse the IPv4 account. Separate credentials are not supported.
  syncIpv4Account: z.boolean(),
  getAddrType: z.enum(GET_ADDR_TYPES),
  prefixDelegation: z.boolean(),
  autoDns: z.boolean(),
  dns1: z.string().trim(),
  dns2: z.string().trim(),
  assignedType: z.enum(ASSIGNED_TYPES),
});
export type Ipv6Settings = z.infer<typeof ipv6SettingsShape>;

const isV6 = (v: string) => z.ipv6().safeParse(v).success;

export const ipv6SettingsSchema = ipv6SettingsShape.superRefine((v, ctx) => {
  if (!v.enabled) return;
  if (v.connectionType === "pppoev6" && !v.syncIpv4Account) {
    ctx.addIssue({
      code: "custom",
      path: ["syncIpv4Account"],
      message: "Turn on Sync IPv4 Account: separate PPPoE credentials are not supported yet",
    });
  }
  if (v.connectionType !== "bridge" && !v.autoDns) {
    if (!isV6(v.dns1)) {
      ctx.addIssue({
        code: "custom",
        path: ["dns1"],
        message: "Enter the primary DNS as an IPv6 address",
      });
    }
    if (v.dns2 !== "" && !isV6(v.dns2)) {
      ctx.addIssue({
        code: "custom",
        path: ["dns2"],
        message: "The secondary DNS is not an IPv6 address",
      });
    }
  }
});

// GET /api/ipv6
export const ipv6ViewSchema = z.object({
  readAt: z.number().int(),
  stale: z.boolean(),
  enabled: z.boolean(),
  status: z.object({
    connectionType: z.string().nullable(),
    // INTERNET_GET ipv6.inet_status ("online" | "offline" | ...).
    internet: z.string().nullable(),
    address: z.string().nullable(),
    dns1: z.string().nullable(),
    dns2: z.string().nullable(),
  }),
  lan: z.object({ prefix: z.string().nullable(), address: z.string().nullable() }),
  // Null when the read holds a value the form cannot show; `settingsNote` says why.
  settings: ipv6SettingsShape.nullable(),
  settingsNote: z.string().nullable(),
  // While IPv6 is off: the last settings it ran with (from the saved snapshot
  // of the Deco's own read), enabled, to offer when it is turned on. Null when
  // there is none: the user picks the type.
  seed: ipv6SettingsShape.nullable(),
  // A hash of the router's raw read, echoed back by the form as `version` (a
  // stale form is refused). The raw read is never served: it can carry the
  // PPPoE credentials.
  version: z.string(),
});
export type Ipv6View = z.infer<typeof ipv6ViewSchema>;

// POST /api/ipv6/settings
// What the typed-confirmation dialog lists: exactly what will be sent.
export function settingsSummary(s: Ipv6Settings): { label: string; value: string }[] {
  if (!s.enabled) return [{ label: "IPv6", value: "Off" }];
  const dns = s.autoDns ? "Auto" : [s.dns1, s.dns2].filter(Boolean).join(", ");
  const rows = [
    { label: "IPv6", value: "On" },
    { label: "Internet Connection Type", value: DIAL_TYPE_LABELS[s.connectionType] },
  ];
  if (s.connectionType === "pppoev6") {
    rows.push({ label: "Sync IPv4 Account", value: s.syncIpv4Account ? "On" : "Off" });
  }
  rows.push(
    { label: "Get IPv6 Address", value: GET_ADDR_LABELS[s.getAddrType] },
    { label: "Prefix Delegation", value: s.prefixDelegation ? "On" : "Off" },
    { label: "DNS Address", value: dns },
    { label: "Assigned Type", value: ASSIGNED_LABELS[s.assignedType] },
  );
  return rows;
}

export const ipv6SaveRequestSchema = z.object({
  settings: ipv6SettingsSchema,
  version: z.string(),
  confirm: z.string(),
});
// The jobs a write queued, in order (a change can need two requests), and a
// warning when only some of them could be queued.
export const jobStartedSchema = z.object({
  jobId: z.number().int(),
  jobIds: z.array(z.number().int()).min(1),
  warning: z.string().nullable(),
});

// 0x4230
export const firewallReadSchema = z.looseObject({
  firewall_list_limit: z.number().optional(),
  firewall_list: z.array(
    z.looseObject({
      id: text.optional(),
      ip: z.string().optional(),
      port: text.optional(),
      protocol: z.string().optional(),
      name: z.string().optional(), // base64
    }),
  ),
});

// One rule. The name is plain here and base64 on the wire.
// tcp only: it is the one protocol an upstream has sent live. udp is inferred
// (port forwarding uses it); add it here once it has run on the M4.
export const FIREWALL_PROTOCOLS = ["tcp"] as const;
export const firewallRuleSchema = z.object({
  ip: z.string().trim().refine(isV6, "Enter an IPv6 address"),
  port: z
    .number("Port is 1 to 65535")
    .int("Port is 1 to 65535")
    .min(1, "Port is 1 to 65535")
    .max(65535, "Port is 1 to 65535"),
  protocol: z.enum(FIREWALL_PROTOCOLS),
  // ceiling: 32 chars is a guess (the router's limit is unknown); raise if the app allows more.
  name: z.string().trim().min(1, "Give the rule a name").max(32, "Name is at most 32 characters"),
});
export type FirewallRule = z.infer<typeof firewallRuleSchema>;

export const firewallViewSchema = z.object({
  readAt: z.number().int(),
  stale: z.boolean(),
  // Add and remove are refused while IPv6 is off (docs/protocol/ipv6.md).
  ipv6Enabled: z.boolean(),
  limit: z.number().int().nullable(),
  rules: z.array(
    z.object({
      id: z.string(),
      ip: z.string(),
      port: z.number(),
      protocol: z.string(),
      name: z.string(),
    }),
  ),
  read: firewallReadSchema,
});
export type FirewallView = z.infer<typeof firewallViewSchema>;

export const firewallAddRequestSchema = z.object({
  rule: firewallRuleSchema,
  basedOn: firewallReadSchema,
  confirm: z.string(),
});
export const firewallRemoveRequestSchema = z.object({
  id: z.string().min(1),
  basedOn: firewallReadSchema,
  confirm: z.string(),
});
