// The hard denylist. `Transport.request()` calls assertOpcodeAllowed() before it
// frames anything, so a denied opcode never reaches the router. Nothing
// bypasses it: not `allowUnverified`, not live scripts, not any flag. Removing
// an entry needs the user's written approval and a plan amendment
// (docs/safety.md). Keep this file in step with the table there.
//
// Opcode values and names come from the Deco app's own opcode table,
// averagenative/deco-local `deco-opcodes.json` (MIT License,
// https://github.com/averagenative/deco-local), copied unchanged to
// ./opcodes.json (content unchanged, whitespace reformatted; JSON has no
// comments, so the licence note lives here, in NOTICE and in docs/reuse.md).

import opcodeTable from "./opcodes.json" with { type: "json" };

// The app's business opcodes all sit in this range. Everything below it (the
// internal ALLOC/token opcodes) or above it (0x8000+ debug, 0xC000+ factory,
// mesh-internal) is refused.
export const OPCODE_MIN = 0x4000;
export const OPCODE_MAX = 0x7fff;

const KNOWN_OPCODES: ReadonlySet<number> = new Set(Object.values(opcodeTable));

export type NeverEntry = { name: string; why: string };

// Every "Never" row of docs/safety.md, one entry per opcode.
export const NEVER: ReadonlyMap<number, NeverEntry> = new Map<number, NeverEntry>([
  [0x401d, { name: "FW_UPDATE", why: "firmware flash" }],
  [0x4205, { name: "FW_DOWNLOAD", why: "firmware fetch/stage" }],
  // QS_*: quick setup, the onboarding state machine
  [0x400b, { name: "QS_M5_SLAVE_TRY", why: "onboarding state machine" }],
  [0x401f, { name: "QS_M5_MASTER_TRY", why: "onboarding state machine" }],
  [0x4020, { name: "QS_M5_MASTER_SET", why: "onboarding state machine" }],
  [0x4021, { name: "QS_M5_SLAVE_SET", why: "onboarding state machine" }],
  [0x4206, { name: "QS_HEART_BEAT", why: "onboarding state machine" }],
  [0x420b, { name: "QS_BATCHES_DEVICE_ALIAS_SET", why: "onboarding state machine" }],
  // QS_EASY_MESH_*: onboarding/bind
  [0x4332, { name: "QS_EASY_MESH_AGENT_WPS_SET", why: "onboarding/bind" }],
  [0x4333, { name: "QS_EASY_MESH_AGENT_SET", why: "onboarding/bind" }],
  [0x4335, { name: "QS_EASY_MESH_AGENT_BIND_SET", why: "onboarding/bind" }],
  [0x4388, { name: "QS_EASY_MESH_DEVICE_ALIAS_SET", why: "onboarding/bind" }],
  [0x4022, { name: "DEVICE_LIST_REMOVE", why: "removes (resets) a Deco from the mesh" }],
  [0x4023, { name: "NETWORK_UNBIND", why: "unbinds the network from the account" }],
  [0x4217, { name: "DEVICE_NETWORK_REMOVE", why: "removes network" }],
  [0x4038, { name: "ACCOUNT_MODIFY", why: "changes the owner TP-Link account" }],
  [0x4218, { name: "DEVICE_ACCOUNT_MODIFY", why: "account on the device" }],
  [0x4253, { name: "DEVICE_LIST_TRANSFER_OWNERSHIP", why: "ownership" }],
  // MANAGER_PERMISSION_*: who can manage the network
  [0x422a, { name: "MANAGER_PERMISSION_SET", why: "who can manage the network" }],
  [0x4247, { name: "MANAGER_PERMISSION_V2_SET", why: "who can manage the network" }],
  [0x4248, { name: "MANAGER_PERMISSION_V2_REMOVE", why: "who can manage the network" }],
  // OPERATION_MODE_*: the Router/AP switch reboots the mesh
  [0x40a1, { name: "OPERATION_MODE_SET", why: "Router/AP switch reboots the mesh" }],
  [0x40a2, { name: "OPERATION_MODE_BACKUP_SET", why: "Router/AP switch reboots the mesh" }],
  [
    0x43d2,
    { name: "OPERATION_MODE_SWITCH_NOT_ALERT_SET", why: "Router/AP switch reboots the mesh" },
  ],
  [0x438a, { name: "EASYMESH_SET", why: "mesh topology" }],
  [0x438b, { name: "EASY_MESH_WPS_SET", why: "mesh topology" }],
  [0x42ed, { name: "HYBRID_MESH_INFO_SET", why: "mesh topology" }],
  [0x4511, { name: "DEVICE_UPDATE_NOC", why: "device certificates" }],
  [0x43eb, { name: "CONFIG_BACKUP_SET", why: "cloud backup" }],
  [0x43ed, { name: "AUTO_BACKUP_SET", why: "cloud backup" }],
  [0x428f, { name: "CLOUD_SERVICE_STATE_CHECK", why: "contacts the cloud" }],
  [0x422e, { name: "FEEDBACK_LOG_BUILD", why: "builds/uploads logs to TP-Link" }],
  [0x42f5, { name: "IOT_ACCOUNT_SYNC", why: "third-party accounts" }],
  [0x4047, { name: "IOT_NEST_ACCOUNT_DELETE", why: "third-party accounts" }],
  [0x4237, { name: "SECURITY_DATABASE_UPDATE", why: "downloads/updates" }],
  [0x4291, { name: "ISP_PROFILE_UPDATE_SET", why: "downloads/updates" }],
  [0x434e, { name: "HY_ISP_PROFILE_UPDATE_SET", why: "downloads/updates" }],
  [0x40a9, { name: "TSS_LOCAL_DISCOVER_DEVICES_SET", why: "smart-setup state" }],
  [0x4091, { name: "DEVICE_TOPOLOGY_SET", why: "mesh topology" }],
  [0x420f, { name: "DEVICE_GATEWAY_SET", why: "moves the main (gateway) role to another Deco" }],
  [0x4204, { name: "ENV_VAR_SYNC", why: "mesh-internal env sync" }],
  [0x4238, { name: "IOT_CLIENT_LIST_MESH_SET", why: "mesh-internal" }],
  [0x4282, { name: "LWA_AUTH_INFO_SET", why: "Amazon account link" }],
  [0x4283, { name: "LWA_LOGOUT", why: "Amazon account link" }],
]);

// Guarded tier (docs/safety.md): refused unless a plan amendment enables that
// exact opcode. Guarded is not denied: the opcodes are legitimate, they can
// just cut the Deco off the internet or the LAN. ENABLED_GUARDED below lists the
// ones an amendment has enabled.
export const GUARDED: ReadonlyMap<number, string> = new Map<number, string>([
  [0x4005, "IPV4_SET"], // enabled by Internet Connection
  [0x4007, "IPV6_SET"], // enabled by the IPv6 feature
  [0x4008, "WIRELESS_SET"], // the main network; guest/IoT partials are normal writes
  [0x4016, "DEVICE_LIST_REBOOT"],
  [0x404f, "WAN_ISP_SET"],
  [0x4058, "WAN_PROFILE_ADD"],
  [0x4059, "WAN_PROFILE_MODIFY"],
  [0x405a, "WAN_PROFILE_DELETE"],
  [0x407c, "WAN_INFO_SET"],
  [0x4093, "SMART_DHCP_SET"],
  [0x4212, "LAN_IP_SET"],
  [0x4214, "DHCP_SET"],
  [0x420e, "VLAN_SET"],
  [0x4225, "IPTV_SET"],
  [0x4227, "MAC_CLONE_SET"],
  [0x4243, "FIXED_WAN_PORT_SET"],
  [0x42eb, "LTE_BACKUP_SET"],
  [0x42e1, "REBOOT_SCHEDULE_SET"],
  [0x427f, "FW_AUTO_UPDATE_SET"],
  [0x420c, "WAN_SET"],
  [0x42d1, "DSL_WAN_SET"],
  [0x43a7, "COMBO_PORT_SWITCH"],
  [0x427d, "SYSTEM_TIME_SET"],
  [0x4216, "WPS_SET"],
  [0x43ba, "CAPTIVE_PORTAL_SET"],
]);

// A Set that throws on add/delete/clear, so nothing can enable an opcode at runtime.
function readOnlySet(items: number[]): ReadonlySet<number> {
  const set = new Set<number>(items);
  const refuse = () => {
    throw new Error("ENABLED_GUARDED is read-only: it changes by amendment in this file only");
  };
  for (const m of ["add", "delete", "clear"] as const) {
    Object.defineProperty(set, m, { value: refuse });
  }
  return Object.freeze(set);
}

// Guarded opcodes a phase has enabled by amendment. An enabled opcode stays in
// the guarded tier: the gate still demands a typed confirmation word for every
// call (registry `confirmWord`). One body-level exception: a WIRELESS_SET body
// that classifyWirelessParams (gate/wirelessBody.ts) proves guest-only is a
// normal write with no word, once 0x4008 is enabled here; every other
// WIRELESS_SET body keeps the word or is refused.
export const ENABLED_GUARDED: ReadonlySet<number> = readOnlySet([
  // IPV6_SET: enabled for the IPv6 feature by amendment, 2026-12-08.
  0x4007,
  // WIRELESS_SET: enabled for the Wi-Fi feature by amendment, 2026-12-09 (user).
  // Guest-only partials are normal writes; main-network bodies need the word
  // `wifi`; each shape has its own grade (WIRELESS_SHAPE_GRADES).
  0x4008,
  // IPV4_SET: enabled for Internet Connection by amendment, 2026-12-19 (decided written approval).
  // Every call needs the word `wan`; each shape keeps its own grade (gate/ipv4Body.ts
  // IPV4_SHAPE_GRADES). m4-verified: Ignore Ping (jobs 52-54), PPPoE settings and DNS
  // (jobs 55-57, 2026-12-19). MTU changes and the other types stay refused per shape
  // unless scripts/live/ passes allowUnverified.
  0x4005,
  // DHCP_SET and LAN_IP_SET: enabled for LAN IP and DHCP Server by amendment, 2026-12-21 (user,
  // written approval). Every call needs the word `dhcp` / `lan-ip` and runs one watched job with
  // automatic rollback; each body must match the app's whole template (gate/lanBody.ts) and stays
  // refused below m4-verified unless scripts/live/ passes allowUnverified. A LAN IP change is
  // refused unless this computer already holds an address in the new network.
  0x4214, 0x4212,
  // DEVICE_LIST_REBOOT, amendment 2026-12-22: satellite only (the gate refuses the main Deco),
  // word `reboot`, go-ahead every time. m4-verified for one satellite (job 111, 2026-12-22).
  0x4016,
  // REBOOT_SCHEDULE_SET, amendment 2026-12-22: word `reboot`, go-ahead every time. `inferred`.
  0x42e1,
]);

export class DeniedOpcodeError extends Error {
  override name = "DeniedOpcodeError";
  readonly opcode: number;
  constructor(opcode: number, reason: string) {
    super(`opcode 0x${opcode.toString(16).padStart(4, "0")} is denied: ${reason}`);
    this.opcode = opcode;
  }
}

// Why an opcode may never be sent, or null when it is not denied.
export function denyReason(opcode: number): string | null {
  if (!Number.isInteger(opcode)) return "not an integer opcode";
  if (opcode < OPCODE_MIN || opcode > OPCODE_MAX) return "outside the business range 0x4000-0x7FFF";
  const never = NEVER.get(opcode);
  if (never) return `${never.name} (${never.why})`;
  if (!KNOWN_OPCODES.has(opcode)) return "not in the app's opcode table";
  return null;
}

export function assertOpcodeAllowed(opcode: number): void {
  const reason = denyReason(opcode);
  if (reason) throw new DeniedOpcodeError(opcode, reason);
}

export function isGuardedOpcode(opcode: number): boolean {
  return GUARDED.has(opcode);
}
