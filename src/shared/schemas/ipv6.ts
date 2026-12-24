import { z } from "zod";
import { isV6 } from "../ipv6Addr.ts";
import { clientTypeSchema } from "./clients.ts";
import { PPPOE_FIELD_MAX } from "./pppoe.ts";

// IPv6 (Advanced -> IPv6): the IPV6_GET read, the status view, the settings
// form and the IPv6 firewall list. Wire values and app labels:
// docs/protocol/ipv6.md. Router bodies parse loose (unknown keys survive).

// Typed confirmation words (registry confirmWord of the two writes).
export const IPV6_CONFIRM = "ipv6";
export const IPV6_FIREWALL_CONFIRM = "ipv6-firewall";

// What the panel says around turning IPv6 on or off. Turning it on took this line's
// IPv4 PPPoE offline both times it was tried (19 and 20 Dec 2026), so the panel
// watches every IPv6 change and an automatic revert only ever goes towards IPv6 off.
export const IPV6_ON_WARNING =
  "Turning IPv6 on has broken this line's internet both times it was tried (19 and 20 Dec 2026). After the change the panel checks the internet; if it does not come back, the panel turns IPv6 off again.";
export const IPV6_OFF_NOTE =
  "If the internet drops after turning IPv6 off, the panel does not turn IPv6 back on by itself: writes stop and you check the Deco app.";
export const IPV6_REVERT_ON_WARNING =
  "Reverting turns IPv6 back on. Turning IPv6 on took this line's internet down on 19 Dec 2026. Keep the Deco app ready on a phone.";

// Bridge passes the ISP's IPv6 through: the Deco no longer routes or filters it.
export const IPV6_BRIDGE_WARNING =
  "With Bridge, devices on your network may get IPv6 addresses straight from your ISP and be reachable from the internet over IPv6, bypassing the Deco's IPv6 firewall.";
// PPPoE IPv6 with its own account (Sync IPv4 Account off): the panel sends a login it cannot check.
export const IPV6_OWN_ACCOUNT_WARNING =
  "A wrong PPPoE username or password can make the ISP block the PPPoE account after repeated failed logins, which also takes IPv4 down. The panel can't undo that.";

export const DIAL_TYPES = ["dynamic_ipv6", "pppoev6", "6to4", "bridge"] as const;
export const GET_ADDR_TYPES = ["auto", "stateful", "stateless", "non_address"] as const;
export const ASSIGNED_TYPES = ["nd_proxy", "slaac", "dhcpv6", "rdnss"] as const;
// What is m4-verified (IPV6_SET jobs 5-13: PPPoE + Sync IPv4 Account, Auto
// address, prefix delegation on, auto DNS, Assigned Type slaac / dhcpv6). The
// other options have a body (docs/protocol/wan.md section 5, app-derived) that
// the gate sends only when the user accepts untested settings (acceptUnverified,
// amendment 2026-12-20; gate/ipv6Body.ts). ceiling: widen a list here and in
// IPV6_SHAPE_GRADES only after that shape has run on the M4 and been recorded
// in docs/capabilities.md.
export const VERIFIED_DIAL_TYPES: readonly (typeof DIAL_TYPES)[number][] = ["pppoev6"];
export const VERIFIED_GET_ADDR_TYPES: readonly (typeof GET_ADDR_TYPES)[number][] = ["auto"];
export const VERIFIED_ASSIGNED_TYPES: readonly (typeof ASSIGNED_TYPES)[number][] = [
  "slaac",
  "dhcpv6",
];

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
      // PPPoE with its own account. The username may be base64 (the app's
      // Base64TypeAdapter); the password is never read into a view.
      user_info: z.looseObject({ username: z.string().optional() }).optional(),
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
  // PPPoE only: reuse the IPv4 account. Off: its own Username and Password.
  syncIpv4Account: z.boolean(),
  username: z.string().trim().max(PPPOE_FIELD_MAX, `At most ${PPPOE_FIELD_MAX} characters`),
  // Write-only: never served. Empty keeps the password the Deco has (only while the Deco
  // already runs PPPoE with its own account; the server refuses it otherwise).
  password: z.string().max(PPPOE_FIELD_MAX, `At most ${PPPOE_FIELD_MAX} characters`),
  getAddrType: z.enum(GET_ADDR_TYPES),
  prefixDelegation: z.boolean(),
  autoDns: z.boolean(),
  dns1: z.string().trim(),
  dns2: z.string().trim(),
  assignedType: z.enum(ASSIGNED_TYPES),
});
export type Ipv6Settings = z.infer<typeof ipv6SettingsShape>;

export const ipv6SettingsSchema = ipv6SettingsShape.superRefine((v, ctx) => {
  if (!v.enabled) return;
  if (v.connectionType === "pppoev6" && !v.syncIpv4Account && v.username === "") {
    ctx.addIssue({ code: "custom", path: ["username"], message: "Enter the PPPoE Username" });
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
  refreshing: z.boolean().optional(),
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
  // The password is never served: the form starts it empty.
  settings: ipv6SettingsShape.omit({ password: true }).nullable(),
  settingsNote: z.string().nullable(),
  // While IPv6 is off: the last settings it ran with (from the saved snapshot
  // of the Deco's own read), enabled, to offer when it is turned on. Null when
  // there is none: the user picks the type.
  seed: ipv6SettingsShape.omit({ password: true }).nullable(),
  // A hash of the router's raw read, echoed back by the form as `version` (a
  // stale form is refused). The raw read is never served: it can carry the
  // PPPoE credentials.
  version: z.string(),
});
export type Ipv6View = z.infer<typeof ipv6ViewSchema>;

// POST /api/ipv6/settings
// What the typed-confirmation dialog lists: exactly what will be sent.
// The password is never shown: only whether a new one is sent.
export function settingsSummary(s: Ipv6Settings): { label: string; value: string }[] {
  if (!s.enabled) return [{ label: "IPv6", value: "Off" }];
  const dns = s.autoDns ? "Auto" : [s.dns1, s.dns2].filter(Boolean).join(", ");
  const rows = [
    { label: "IPv6", value: "On" },
    { label: "Internet Connection Type", value: DIAL_TYPE_LABELS[s.connectionType] },
  ];
  if (s.connectionType === "bridge") return rows;
  if (s.connectionType === "pppoev6") {
    rows.push({ label: "Sync IPv4 Account", value: s.syncIpv4Account ? "On" : "Off" });
    if (!s.syncIpv4Account) {
      rows.push(
        { label: "Username", value: s.username },
        { label: "Password", value: s.password ? "New password" : "Unchanged" },
      );
    }
  }
  if (s.connectionType !== "6to4") {
    rows.push(
      { label: "Get IPv6 Address", value: GET_ADDR_LABELS[s.getAddrType] },
      { label: "Prefix Delegation", value: s.prefixDelegation ? "On" : "Off" },
    );
  }
  rows.push(
    { label: "DNS Address", value: dns },
    { label: "Assigned Type", value: ASSIGNED_LABELS[s.assignedType] },
  );
  return rows;
}

// Which PPPoE login fields an IPv6 change sends in wan.user_info, the way the app's z2
// builds it. `running`: the Deco already runs PPPoE IPv6 with its own account (its decoded
// username), else null. From that state only what changed is sent (the password counts
// only when typed: it is never read); from any other state both. Shared by the body
// builder (server/features/ipv6/body.ts) and the confirm dialog, which quotes the shorter
// rollback windows whenever a login is sent.
export function ownLoginFields(
  next: Pick<
    Ipv6Settings,
    "enabled" | "connectionType" | "syncIpv4Account" | "username" | "password"
  >,
  running: { username: string } | null,
): { username: boolean; password: boolean } {
  if (!next.enabled || next.connectionType !== "pppoev6" || next.syncIpv4Account) {
    return { username: false, password: false };
  }
  if (!running) return { username: true, password: true };
  return { username: next.username !== running.username, password: next.password !== "" };
}

export const sendsOwnLogin = (...a: Parameters<typeof ownLoginFields>) => {
  const f = ownLoginFields(...a);
  return f.username || f.password;
};

// The settings of a change that are below m4-verified on this Deco, by their app names
// (empty: every shape it sends has run on the M4). Mirrors the shapes the gate grades
// (gate/ipv6Body.ts IPV6_SHAPE_GRADES); a test holds the two together.
export function untestedSettings(s: Ipv6Settings): string[] {
  if (!s.enabled) return [];
  const out: string[] = [];
  if (!VERIFIED_DIAL_TYPES.includes(s.connectionType)) {
    out.push(`Internet Connection Type: ${DIAL_TYPE_LABELS[s.connectionType]}`);
  }
  if (s.connectionType === "bridge") return out;
  if (s.connectionType === "pppoev6" && !s.syncIpv4Account) {
    out.push("Sync IPv4 Account: Off (its own Username and Password)");
  }
  if (s.connectionType !== "6to4") {
    if (!VERIFIED_GET_ADDR_TYPES.includes(s.getAddrType)) {
      out.push(`Get IPv6 Address: ${GET_ADDR_LABELS[s.getAddrType]}`);
    }
    if (!s.prefixDelegation) out.push("Prefix Delegation: Off");
  }
  if (!s.autoDns) out.push("DNS Address: Manual");
  if (!VERIFIED_ASSIGNED_TYPES.includes(s.assignedType)) {
    out.push(`Assigned Type: ${ASSIGNED_LABELS[s.assignedType]}`);
  }
  return out;
}

// Everything untested a change would send: its own settings, and the current ones its
// automatic undo would send back (a change from an untested state to a tested one still
// needs them). `from`: the current settings while IPv6 is on, else null (the undo of a
// change made while off turns IPv6 off, which is tested; the undo of turning IPv6 off is
// never automatic).
export function untestedChange(
  to: Ipv6Settings,
  from: Omit<Ipv6Settings, "password"> | null,
): string[] {
  const out = untestedSettings(to);
  if (to.enabled && from?.enabled) {
    for (const name of untestedSettings({ ...from, password: "" })) {
      out.push(`${name} (to put back if it fails)`);
    }
  }
  return out;
}

export const ipv6SaveRequestSchema = z.object({
  settings: ipv6SettingsSchema,
  version: z.string(),
  confirm: z.string(),
  // The user ticked "Send untested settings" (amendment 2026-12-20): IPV6_SET shapes below
  // m4-verified may be sent, still with the word and as one watched job. IPv6 settings only.
  acceptUnverified: z.boolean().optional(),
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
// The app's three, in its order. Which of them the panel may send is graded per protocol in
// gate/firewallBody.ts.
export const FIREWALL_PROTOCOLS = ["all", "tcp", "udp"] as const;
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
export type FirewallProtocol = FirewallRule["protocol"];

export const firewallViewSchema = z.object({
  readAt: z.number().int(),
  stale: z.boolean(),
  refreshing: z.boolean().optional(),
  // Add and remove are refused while IPv6 is off (docs/protocol/ipv6.md).
  ipv6Enabled: z.boolean(),
  limit: z.number().int().nullable(),
  // Whether a rule may be edited in place (0x4233): only once that write is m4-verified.
  canEdit: z.boolean(),
  rules: z.array(
    z.object({
      id: z.string(),
      ip: z.string(),
      // Text when it is not one plain number: one odd rule must not hide the list.
      port: z.union([z.number(), z.string()]),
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
export const firewallEditRequestSchema = firewallAddRequestSchema.extend({ id: z.string().min(1) });
export const firewallRemoveRequestSchema = z.object({
  id: z.string().min(1),
  basedOn: firewallReadSchema,
  confirm: z.string(),
});

// 0x4234, the app's IPv6ClientBean. Only an empty list has been recorded on our M4, so every
// key is optional and an odd value or entry never fails the list.
const lenient = z.string().optional().catch(undefined);
export const ipv6ClientsReadSchema = z.looseObject({
  client_list: z.array(
    z.looseObject({ name: lenient, mac: lenient, ip: lenient, client_type: lenient }).catch({}),
  ),
});

// GET /api/ipv6/clients: the devices a firewall rule can be added for. No MACs.
export const ipv6ClientsViewSchema = z.object({
  readAt: z.number().int(),
  stale: z.boolean(),
  refreshing: z.boolean().optional(),
  clients: z.array(z.object({ name: z.string(), ip: z.string(), type: clientTypeSchema })),
});
export type Ipv6ClientsView = z.infer<typeof ipv6ClientsViewSchema>;
