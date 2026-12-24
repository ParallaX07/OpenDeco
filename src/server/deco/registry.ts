// The opcode registry: every named read and write the panel may send, with the
// evidence grade for our M4 (see docs/capabilities.md for the evidence).
// Feature services call the registry by name and never build frames.

import type { z } from "zod";
import { deviceListResultSchema } from "../../shared/schemas/deviceList.ts";
import { GUARDED } from "./denylist.ts";

// The firmware our grades are tied to. docs/ is not in the Docker image, so the
// version is baked in here; keep it equal to the "Firmware" row of
// docs/capabilities.md. A different version on connect makes the server
// read-only until the probe is rerun and both are updated.
export const EXPECTED_FIRMWARE = "1.8.2 Build 20251027 Rel. 36869";

// m4-verified: written, read back and restored on our M4. m4-read: a read
// answered on our M4. upstream-verified: verified live by an upstream project
// on another model. inferred: APK bean or opcode pattern only.
// absent: status 12 on our M4. rejected: error_code 1 to an empty read body.
export type Grade =
  | "m4-verified"
  | "m4-read"
  | "upstream-verified"
  | "inferred"
  | "absent"
  | "rejected";

export type RegistryEntry = {
  name: string;
  opcode: number;
  kind: "read" | "write";
  grade: Grade;
  // Guarded tier (docs/safety.md): refused until a phase enables the opcode.
  guarded: boolean;
  // Writes only. The write area (a DECO_WRITES entry) the gate checks the ticket
  // and the caller against, whether the write can cut the user off or change the
  // mesh (a caller can only raise this), and the reads the gate snapshots in
  // full before sending (the write's own read is always one of them).
  area?: string;
  disruptive?: boolean;
  snapshotReads?: readonly string[];
  // Guarded writes only: the word the caller must type for every call. The
  // gate refuses an enabled guarded write unless `spec.confirm` equals it.
  confirmWord?: string;
  // Writes only. Apply-with-rollback: once a job of this write is done, the gate
  // holds the change for Keep Changes and sends the snapshot back (the same
  // write, as its own job) on a failed connectivity check, Revert or no answer.
  // Needs a restore body even when the write is disruptive.
  rollback?: boolean;
  // Writes only. "reboot": the write changes no setting, so there is nothing to read back or
  // restore. The gate sends it once, never resends, and judges it by the node list (jobs.ts).
  // "remove": entries are deleted for good, so there is no undo. The gate sends it once and
  // judges it by its own reads: the entries are gone and the other lists did not change.
  // "optimize": the Deco picks new channels; no undo. Sent once, never resent, and judged by
  // the Wi-Fi read answering and every Deco that was online coming back.
  effect?: "reboot" | "remove" | "optimize";
  // Writes only: the app sends no body, so neither do we (the job's params stay empty).
  noBody?: true;
  // Reads only: an action on the Deco that answers like a read (Network Optimization's scan).
  // Never polled, swept or snapshotted; sent only for an explicit user action, and below
  // m4-read only when the caller passes `allowUnverified` (scripts/live/).
  userAction?: true;
  // Shared Zod schema (src/shared/schemas/) for the reply result or write
  // params. Unset until the feature that uses the opcode defines it.
  bodySchema?: z.ZodType;
  // Reads that need a request body: the only `params` this opcode may be sent with, fixed here
  // (a caller picks one by index, never passes its own). Absent = an empty read.
  params?: readonly Readonly<Record<string, unknown>>[];
  // Reads left out of live:snapshot's default run (slow, personal data, or no use as undo
  // data): read only when named with --only or when a screen asks.
  onDemand?: true;
};

const read = (name: string, opcode: number, bodySchema?: z.ZodType): RegistryEntry => ({
  name,
  opcode,
  kind: "read",
  grade: "m4-read",
  guarded: GUARDED.has(opcode),
  ...(bodySchema && { bodySchema }),
});

// A read not yet answered on our M4 (grade `inferred`, from the APK). The session refuses it
// unless it was built with `inferredReads`, which only scripts/live/sweep.ts does.
const sweepRead = (
  name: string,
  opcode: number,
  ...params: Record<string, unknown>[]
): RegistryEntry => ({
  ...read(name, opcode),
  grade: "inferred",
  ...(params.length > 0 && { params }),
});

const ROUTE_READS = [
  "ROUTE_STATIC_LIST_GET",
  "ROUTE_SYSTEM_LIST_GET",
  "LAN_IP_GET",
  "IPV4_GET",
] as const;

const write = (
  name: string,
  opcode: number,
  meta: {
    area: string;
    disruptive?: boolean;
    reads: readonly string[];
    confirm?: string;
    rollback?: boolean;
    effect?: "reboot" | "remove" | "optimize";
  },
  grade: Grade = "upstream-verified",
): RegistryEntry => ({
  name,
  opcode,
  kind: "write",
  grade,
  guarded: GUARDED.has(opcode),
  area: meta.area,
  disruptive: meta.disruptive ?? false,
  snapshotReads: meta.reads,
  ...(meta.confirm && { confirmWord: meta.confirm }),
  ...(meta.rollback && { rollback: true }),
  ...(meta.effect && { effect: meta.effect }),
});

// Names are the app's own (deco-opcodes.json minus the TMP_APPV2_OP_ prefix).
export const REGISTRY: readonly RegistryEntry[] = [
  // --- Reads: every opcode of the 2026-12-08 sweep that answered on our M4. ---
  // Not registered although m4-read: 0x4061 (network/mac_clone/read), 0x4063
  // (network/vlan/read) and 0x4240 (cwmp/cwmp/get). They are not in the app's
  // opcode table (opcodes.json), so the denylist refuses them.
  read("COMP_NEGOTIATE", 0x4001), // component_list/mobile/read
  read("COMP_NEGOTIATE_BT", 0x4002), // component_list/bluetooth/read
  read("IPV4_GET", 0x4004), // network/wan_ipv4/read
  read("IPV6_GET", 0x4006), // network/ipv6/read
  read("WIRELESS_GET", 0x4009), // wireless/wlan/read
  read("LOCATION_GET", 0x400a), // wireless/bridge/read
  read("INTERNET_GET", 0x400c), // network/internet/read
  read("DEVICE_LIST_GET", 0x400f, deviceListResultSchema), // device/device_list/read
  read("SPEEDTEST_INFO_GET", 0x4010), // device/speedtest/read
  read("CLIENT_LIST_GET", 0x4012), // client/client_list/read
  read("CLIENT_LIST_SPEED_GET", 0x4014), // client/traffic_stat/list
  read("BLOCKED_LIST_GET", 0x4018), // client/black_list/list
  read("AUTO_LED_GET", 0x401a), // device/led/read
  read("OWNER_LIST_GET", 0x4029), // smart_network/patrol_owner/list
  read("DEFAULT_FILTER_LEVEL_GET", 0x4035), // smart_network/patrol_filter/table
  read("QOS_MODE_GET", 0x4036), // smart_network/tm_qos/read
  read("PROFILE_GET", 0x4039), // component_list/profile/read
  read("SECURITY_INFO_GET", 0x403b), // security/info/read
  read("SECURITY_HISTORY_GET", 0x403d), // security/history/get
  read("IOT_SPACE_LIST_GET", 0x4050), // iot_device/iotspace/getlist
  read("IOT_OWNER_LIST_GET", 0x4060), // iot_device/iotowner/getlist
  read("ONE_CLICK_LIST_GET", 0x4070), // iot_automation/iotoneclick/getlist
  read("ONE_CLICK_HISTORY_GET", 0x4079), // iot_automation/iotoneclick/get_history
  read("AUTOMATION_TASK_LIST_GET", 0x4080), // iot_automation/iotautomation/get_tasklist
  read("AUTOMATION_HISTORY_GET", 0x408c), // iot_automation/iotautomation/get_history
  read("SMART_DHCP_GET", 0x4092), // dhcp/dhcp_ap/read
  read("DEVICE_SIGNAL_LEVEL_LIST_GET", 0x4094), // device/signal_level_list/get
  read("OPERATION_MODE_GET", 0x40a0), // device/sysmode/read
  read("PORT_FORWARDING_LIST_GET", 0x40b0), // nat/vs/getlist
  read("IP_RESERVATION_LIST_GET", 0x40c0), // client/addr_reservation/getlist
  read("DDNS_GET", 0x40d0), // ddns/ddns/get
  read("FAST_ROAMING_GET", 0x4208), // wireless/ieee80211r/read
  read("VLAN_GET", 0x420d), // pydeco/iptv_vlan/read
  read("LAN_IP_GET", 0x4211), // network/lan_ip/read
  read("DHCP_GET", 0x4213), // dhcp/dhcp_info/read
  read("WPS_GET", 0x4215), // wps/status/get
  read("BANDWIDTH_GET", 0x4219), // smart_network/bandwidth/get
  read("BEAMFORMING_GET", 0x421b), // wireless/beamforming/read
  read("SIP_ALG_GET", 0x421d), // nat/sip_alg/read
  read("IPTV_GET", 0x4224), // iptv/iptv/get
  read("MAC_CLONE_GET", 0x4226), // pydeco/mac_clone/read
  read("DEVICE_LIST_SPEED_GET", 0x422f), // device/speedinfo/read
  read("IPV6_FIREWALL_LIST_GET", 0x4230), // ipv6_firewall/firewall/read
  read("IPV6_CLIENT_LIST_GET", 0x4234), // ipv6_firewall/client/read
  read("GA_INFO_LIST_GET", 0x4239), // ga_info/status/get
  read("CLIENT_LEASE_GET", 0x423d), // client/lease/get
  read("FIXED_WAN_PORT_GET", 0x4242), // device/fixed_wan_port/get
  read("UPNP_GET", 0x424a), // network/upnp/read
  read("WIRELESS_BANDWIDTH_ENHANCE_GET", 0x4251), // wireless/bandwidth_enhance/read
  read("MAC_CLONE_CLIENT_LIST_GET", 0x4293), // network/mac_clone_list/read
  read("ROUTE_STATIC_LIST_GET", 0x4294), // network/routes_static/getlist
  read("ROUTE_SYSTEM_LIST_GET", 0x4298), // network/routes_system/getlist
  read("REBOOT_SCHEDULE_GET", 0x42e0), // device/reboot/read
  read("BANDWIDTH_SWITCH_INFO_GET", 0x42f0), // wireless/bandwidth_switch/read
  read("CLIENT_ISOLATION_GET", 0x4302), // client/client_isolation/read
  read("VPN_SERVER_INFO_GET", 0x4360), // vpn_server/server/read
  read("VPN_CLIENT_INFO_GET", 0x4370), // vpn_client/config/read
  read("VPN_CLIENT_SERVER_LIST_GET", 0x4372), // vpn_client/server/load
  read("ECO_MODE_SETTINGS_GET", 0x43c0), // device/eco_mode/read
  read("WIFI_SCHEDULE_SETTINGS_GET", 0x43c2), // wireless/wifi_schedule/read

  // --- Parity reads answered on our M4 (live:sweep, 2026-12-22). Fixed bodies from the app's
  // beans (3.10.795); the session wraps them as the app does, {config_version, params}. ---
  // Monthly Report (cloud/message/report) holds client names, MACs and usage: read it when a
  // screen asks, never in a poll loop.
  { ...read("MONTHLY_REPORT_GET", 0x40e0), onDemand: true },
  { ...read("MONTHLY_REPORT_MGR_GET", 0x4222), onDemand: true },
  // Only the OpenVPN type answers on our M4 (the other three of the app's VPNServerType are
  // refused), so it is the only body the panel can send.
  // It answered null: no undo data for any write.
  { ...read("VPN_SERVER_GET", 0x4361), params: [{ type: "openvpn" }], onDemand: true },

  // The Deco's clock: absent (status 12) on our M4, so the Wi-Fi Schedule's window guard cannot
  // pass there. Kept for that guard; never polled.
  { ...read("SYSTEM_TIME_GET", 0x427c), grade: "absent" },

  // --- Unverified reads (`vp run live:sweep --only <name>` only). ---
  // `cloud/message/read`: not a plain read, it may mark messages as read.
  sweepRead("MESSAGE_LIST_GET", 0x4028),
  // The app's first request (the app F, F0, c1).
  sweepRead("DEFAULT_WEBSITE_APP_GET", 0x403a, {
    version: 4390,
    start_index: 0,
    version_list: [4390, 1176],
  }),

  // --- Writes (docs/capabilities.md, priority features) ---
  // m4-verified: AUTO_LED_SET (LED canary) and IPV6_SET (2026-12-08, jobs 5-13:
  // off/on write-backs, on->off, off->on in the app's two-request order, assigned
  // type slaac->dhcpv6->slaac, each read back; docs/capabilities.md). The grade
  // covers only those shapes: pppoev6 + Sync IPv4 Account, Auto address, PD on,
  // auto DNS; every other IPV6_SET body stays unverified and the builders refuse
  // it. Below m4-verified a write needs `allowUnverified` (live scripts only).
  // IPV6_GET is the verify read; INTERNET_GET (IPv4 dial
  // status) and the firewall list are diagnostic snapshots only, never compared.
  // Watched (Keep Changes / Revert): turning IPv6 on took the PPPoE line down on
  // 19 Dec 2026. A revert toward IPv6 off runs on its own; one that would turn IPv6
  // on only on the user's own Revert (gate/ipv6Body.ts ipv6RevertTurnsOn).
  write(
    "IPV6_SET",
    0x4007,
    {
      area: "ipv6",
      disruptive: true,
      reads: [
        "IPV6_GET",
        "INTERNET_GET",
        "IPV6_FIREWALL_LIST_GET",
        "IPV4_GET",
        "IPV6_CLIENT_LIST_GET",
      ],
      confirm: "ipv6",
      rollback: true,
    },
    "m4-verified",
  ),
  // IPV4_SET (docs/protocol/wan.md; app-derived (3.10.795)): every IPv4 Internet Connection setting, Ignore Ping
  // from WAN included. Guarded and enabled (ENABLED_GUARDED, amendment 2026-12-19). The entry is
  // m4-verified (Ignore Ping, jobs 52-54, 2026-12-19) but the grade is per shape
  // (gate/ipv4Body.ts): every other shape is still `inferred` and refused.
  // Re-dials the WAN, so disruptive; watched (Keep Changes / Revert),
  // with a partial restore limited to the changed paths. The snapshot reads are
  // wan.md's "Safe test plan" set; INTERNET_GET carries the PPPoE password, which the
  // gate drops before saving (gate/snapshotSecrets.ts).
  write(
    "IPV4_SET",
    0x4005,
    {
      area: "wan",
      disruptive: true,
      reads: ["IPV4_GET", "INTERNET_GET", "IPV6_GET", "IPV6_FIREWALL_LIST_GET", "LAN_IP_GET"],
      confirm: "wan",
      rollback: true,
    },
    "m4-verified",
  ),
  // The three Advanced writes under Internet Connection (docs/protocol/wan.md sections 2-4).
  // All guarded, NOT enabled (ENABLED_GUARDED) and `inferred`: app-derived (3.10.795), never run
  // on any Deco, so the gate refuses them ("Not verified on this Deco yet"). Each re-applies
  // the WAN or the LAN ports, so each is disruptive and watched (Keep Changes / Revert) with a
  // restore built from the snapshot. The shape is graded per body (gate/wanAdvancedBody.ts).
  // MAC Clone 0x4227: off {enable:false}; on {enable:true, clone_mode, mac}.
  write(
    "MAC_CLONE_SET",
    0x4227,
    {
      area: "mac-clone",
      disruptive: true,
      reads: ["MAC_CLONE_GET", "IPV4_GET", "INTERNET_GET"],
      confirm: "mac-clone",
      rollback: true,
    },
    "inferred",
  ),
  // WAN Port 0x4243: {type:"auto"} or {type:"fixed", fixed_wan_port} with the LINKED port only.
  write(
    "FIXED_WAN_PORT_SET",
    0x4243,
    {
      area: "wan-port",
      disruptive: true,
      reads: ["FIXED_WAN_PORT_GET", "IPV4_GET", "INTERNET_GET"],
      confirm: "wan-port",
      rollback: true,
    },
    "inferred",
  ),
  // IPTV/VLAN 0x420E (the M4's app sends this, never IPTV_SET 0x4225, which stays unregistered
  // and so refused): a read-modify-write of VLAN_GET. Only the app's off body and the
  // snapshot clone (the restore) are built.
  write(
    "VLAN_SET",
    0x420e,
    {
      area: "iptv",
      disruptive: true,
      reads: ["VLAN_GET", "IPTV_GET", "IPV4_GET", "INTERNET_GET"],
      confirm: "iptv",
      rollback: true,
    },
    "inferred",
  ),
  // LAN IP and DHCP Server (docs/protocol/lan.md sections 6 and 8; area lan). Both guarded and in
  // ENABLED_GUARDED since 2026-12-21 (commit bdf2636). DHCP_SET `m4-verified` on 2026-12-21 (jobs
  // 77-80, data/dhcp-verify/): written with a change (Primary DNS) and restored. LAN_IP_SET stays
  // `inferred`: only a same-value write-back was sent (job 81), a changed LAN IP is unseen on any
  // Deco, and the user chose to keep real changes refused in the panel. Per-shape grades
  // in gate/lanBody.ts. Each re-addresses the LAN
  // or re-applies the DHCP server, so each is disruptive and watched (Keep Changes / Revert) with a
  // restore built from the snapshot. Smart DHCP 0x4093 stays unregistered.
  write(
    "DHCP_SET",
    0x4214,
    {
      area: "lan",
      disruptive: true,
      reads: [
        "DHCP_GET",
        "LAN_IP_GET",
        "IP_RESERVATION_LIST_GET",
        "DEVICE_LIST_GET",
        "CLIENT_LEASE_GET",
      ],
      confirm: "dhcp",
      rollback: true,
    },
    "m4-verified",
  ),
  write(
    "LAN_IP_SET",
    0x4212,
    {
      area: "lan",
      disruptive: true,
      reads: ["LAN_IP_GET", "DHCP_GET", "IP_RESERVATION_LIST_GET", "IPV4_GET"],
      confirm: "lan-ip",
      rollback: true,
    },
    "inferred",
  ),
  // Deco nodes (docs/protocol/nodes.md).
  // Location: a preset only (custom names are refused). Cosmetic, restorable.
  write("NICKNAME_SET", 0x4003, { area: "nodes", reads: ["DEVICE_LIST_GET"] }, "m4-verified"),
  // Reboot a Deco ({device_list:[{device_id}]}). Guarded and enabled: one satellite only, proven
  // on our M4 (job 111, 2026-12-22). The gate refuses the main Deco and longer lists.
  {
    ...write(
      "DEVICE_LIST_REBOOT",
      0x4016,
      {
        area: "reboot",
        disruptive: true,
        reads: ["DEVICE_LIST_GET", "CLIENT_LIST_GET", "IPV4_GET"],
        confirm: "reboot",
      },
      "m4-verified",
    ),
    effect: "reboot",
  },
  // Reboot Schedule. Guarded and enabled, but `inferred`, so the panel still refuses it. An
  // enabled schedule reboots the mesh unattended;
  // the shape is graded per body (gate/nodeBody.ts). Disruptive: a mismatch stops writes.
  write(
    "REBOOT_SCHEDULE_SET",
    0x42e1,
    {
      area: "reboot-schedule",
      disruptive: true,
      reads: ["REBOOT_SCHEDULE_GET"],
      confirm: "reboot",
    },
    "inferred",
  ),
  // NAT Forwarding, DDNS and Static Routing (docs/protocol/lan.md): reversible writes,
  // m4-verified by live:lan on 2026-12-21 (data/lan-verify/), except DDNS_SET. Each snapshots its own list read, and the read-back is that read.
  // Port Forwarding (area nat): add "add", modify "edit", delete "delete".
  write(
    "PORT_FORWARDING_ADD",
    0x40b1,
    { area: "nat", reads: ["PORT_FORWARDING_LIST_GET"] },
    "m4-verified",
  ),
  write(
    "PORT_FORWARDING_MODIFY",
    0x40b2,
    { area: "nat", reads: ["PORT_FORWARDING_LIST_GET"] },
    "m4-verified",
  ),
  write(
    "PORT_FORWARDING_DELETE",
    0x40b3,
    { area: "nat", reads: ["PORT_FORWARDING_LIST_GET"] },
    "m4-verified",
  ),
  // UPnP and SIP ALG (area nat): one `enable` key, operation "set".
  write("UPNP_SET", 0x424b, { area: "nat", reads: ["UPNP_GET"] }, "m4-verified"),
  write("SIP_ALG_SET", 0x421e, { area: "nat", reads: ["SIP_ALG_GET"] }, "m4-verified"),
  // DDNS 0x40D1 (area ddns): the panel only turns it off, {ddns_status:false}. Setting a provider
  // makes the Deco call an outside service with the user's credentials (TP-Link mode: the
  // TP-Link cloud), so no such body is built, and the gate refuses any other body (policy.ts).
  // inferred: the off body is the app's and PedroGrilo's; no source ran it on a Deco.
  write("DDNS_SET", 0x40d1, { area: "ddns", reads: ["DDNS_GET"] }, "inferred"),
  // Static Routing (area routes): add "add", modify "edit", remove "remove". The name is plain text
  // (read back so on the M4, jobs 72-76).
  // The route guards (features/lan/guards.ts) also read the system routes and the WAN addresses
  // (LAN_IP_GET, IPV4_GET), so a route write snapshots them too.
  // m4-verified 2026-12-21 (jobs 72-76, data/lan-verify/): the name is stored as plain text.
  write("ROUTE_STATIC_ADD", 0x4299, { area: "routes", reads: ROUTE_READS }, "m4-verified"),
  write("ROUTE_STATIC_MODIFY", 0x4297, { area: "routes", reads: ROUTE_READS }, "m4-verified"),
  write("ROUTE_STATIC_REMOVE", 0x4296, { area: "routes", reads: ROUTE_READS }, "m4-verified"),
  // IPv6 firewall (docs/protocol/ipv6.md). Own area; usable only while IPv6 is on
  // with a prefix. Opens inbound ports, so each call needs the typed word. m4-verified 2026-12-24
  // (jobs 129-134): one TCP, UDP or All rule added, one id removed; gate/firewallBody.ts refuses
  // any other body.
  write(
    "IPV6_FIREWALL_LIST_ADD",
    0x4231,
    {
      area: "ipv6-firewall",
      reads: ["IPV6_FIREWALL_LIST_GET", "IPV6_GET"],
      confirm: "ipv6-firewall",
    },
    "m4-verified",
  ),
  write(
    "IPV6_FIREWALL_LIST_REMOVE",
    0x4232,
    {
      area: "ipv6-firewall",
      reads: ["IPV6_FIREWALL_LIST_GET", "IPV6_GET"],
      confirm: "ipv6-firewall",
    },
    "m4-verified",
  ),
  // Modify 0x4233 (docs/protocol/wan.md section 6): the app sends the whole rule with its id,
  // {firewall_list:[{id, ip, name:b64, port:int, protocol}]}, operation "edit". m4-verified
  // 2026-12-24 (jobs 135-137): one edit changed the address, port, protocol and name.
  write(
    "IPV6_FIREWALL_LIST_MODIFY",
    0x4233,
    {
      area: "ipv6-firewall",
      reads: ["IPV6_FIREWALL_LIST_GET", "IPV6_GET"],
      confirm: "ipv6-firewall",
    },
    "m4-verified",
  ),
  // WIRELESS_SET is guarded and enabled by amendment (2026-12-09). Area `wifi` covers it and the
  // extras below; the gate sorts a WIRELESS_SET body by content
  // (gate/wirelessBody.ts): a guest-only partial is a normal write, a body with
  // a `host` key needs the typed word, anything else is refused. Every one
  // restarts the radios, so it is disruptive. docs/protocol/wifi.md.
  // m4-verified 2026-12-09 (jobs 29-36, 44-49): the grade is per shape (WIRELESS_SHAPE_GRADES);
  // main-security and a 5 GHz band toggle stay refused.
  write(
    "WIRELESS_SET",
    0x4008,
    {
      area: "wifi",
      disruptive: true,
      reads: ["WIRELESS_GET", "CLIENT_LIST_GET"],
      confirm: "wifi",
    },
    "m4-verified",
  ),
  // Fast Roaming (TMP_APPV2_OP_11R_SET): capture-confirmed (pydeco), one key.
  // m4-verified 2026-12-09 (jobs 37-39).
  write(
    "FAST_ROAMING_SET",
    0x4209,
    {
      area: "wifi",
      disruptive: true, // radio re-apply: no automatic restore
      reads: ["FAST_ROAMING_GET"],
    },
    "m4-verified",
  ),
  // Beamforming: X60 write-back only (deco-local), one key.
  // m4-verified 2026-12-09 (jobs 40-42).
  write(
    "BEAMFORMING_SET",
    0x421c,
    {
      area: "wifi",
      disruptive: true, // radio re-apply: no automatic restore
      reads: ["BEAMFORMING_GET"],
    },
    "m4-verified",
  ),
  // ECO Mode: the whole object, read-modify-write (docs/protocol/eco.md). 2.4 GHz re-applies, so
  // disruptive: no automatic restore, typed word. Graded per shape (gate/ecoBody.ts).
  // m4-verified 2026-12-22 (jobs 92-94): on (all_day) and off.
  write(
    "ECO_MODE_SETTINGS_SET",
    0x43c1,
    {
      area: "eco",
      disruptive: true,
      confirm: "eco",
      reads: [
        "ECO_MODE_SETTINGS_GET",
        "WIFI_SCHEDULE_SETTINGS_GET",
        "COMP_NEGOTIATE",
        "AUTO_LED_GET",
        "WIRELESS_GET",
      ],
    },
    "m4-verified",
  ),
  // WPS start / stop (docs/protocol/wifi.md D). Guarded and NOT enabled (denylist.ts): nothing
  // can send it until the user approves. A join cannot be undone, so there is no restore.
  write(
    "WPS_SET",
    0x4216,
    {
      area: "wps",
      disruptive: true,
      reads: ["WPS_GET", "CLIENT_LIST_GET"],
      confirm: "wps",
    },
    "inferred",
  ),
  // Wi-Fi schedule: the full 5 keys. While on, every Deco's Wi-Fi goes off in the
  // window, including the phone running the panel: disruptive, typed word.
  // upstream-verified (X60 write-back): no shape is verified on the M4, graded per shape
  // (gate/wifiScheduleBody.ts). An enable also passes the gate's wired-to-main and time-window
  // guards. WIRELESS_GET: the main network's band switches are checked after the write.
  write(
    "WIFI_SCHEDULE_SETTINGS_SET",
    0x43c3,
    {
      area: "wifi",
      disruptive: true,
      reads: [
        "WIFI_SCHEDULE_SETTINGS_GET",
        "ECO_MODE_SETTINGS_GET",
        "COMP_NEGOTIATE",
        "WIRELESS_GET",
      ],
      confirm: "wifi-schedule",
    },
    "upstream-verified",
  ),
  // m4-verified 2026-12-09 (jobs 17-20, docs/capabilities.md). CLIENT_LIST_SET's
  // grade covers the rename shape only: every other shape is graded in gate/clientBody.ts.
  // The whole line's speed: watched like a write that could cut it (docs/protocol/qos.md).
  // m4-verified with QoS on before and after only (jobs 124-125); gate/qosBody.ts holds the rest.
  write(
    "BANDWIDTH_SET",
    0x421a,
    {
      area: "qos",
      disruptive: true,
      rollback: true,
      confirm: "qos",
      reads: ["BANDWIDTH_GET", "CLIENT_LIST_GET"],
    },
    "m4-verified",
  ),
  // The report switch. MONTHLY_REPORT_GET is not snapshotted: it holds client names and MACs,
  // and a copy could not be written back anyway.
  write("MONTHLY_REPORT_MGR_SET", 0x4223, { area: "report", reads: ["MONTHLY_REPORT_MGR_GET"] }),
  write("CLIENT_LIST_SET", 0x4013, { area: "clients", reads: ["CLIENT_LIST_GET"] }, "m4-verified"),
  write(
    "CLIENT_LIST_BLOCK",
    0x4017,
    { area: "clients", reads: ["CLIENT_LIST_GET", "BLOCKED_LIST_GET"] },
    "m4-verified",
  ),
  write(
    "BLOCKED_LIST_UNBLOCK",
    0x4019,
    { area: "clients", reads: ["BLOCKED_LIST_GET"] },
    "m4-verified",
  ),
  // Global device isolation, the master switch of the per-client flags (clients.md section 12).
  write(
    "CLIENT_ISOLATION_SET",
    0x4303,
    { area: "clients", reads: ["CLIENT_ISOLATION_GET", "CLIENT_LIST_GET"] },
    "m4-verified",
  ),
  // Removes offline clients for good (clients.md section 13): no undo exists.
  write(
    "CLIENT_LIST_REMOVE",
    0x4090,
    {
      area: "clients",
      disruptive: true,
      effect: "remove",
      reads: ["CLIENT_LIST_GET", "BLOCKED_LIST_GET", "IP_RESERVATION_LIST_GET", "OWNER_LIST_GET"],
    },
    "inferred",
  ),
  write("AUTO_LED_SET", 0x401b, { area: "led", reads: ["AUTO_LED_GET"] }, "m4-verified"),
  write(
    "IP_RESERVATION_LIST_ADD",
    0x40c1,
    { area: "reservations", reads: ["IP_RESERVATION_LIST_GET"] },
    "m4-verified",
  ),
  write(
    "IP_RESERVATION_MODIFY",
    0x40c2,
    { area: "reservations", reads: ["IP_RESERVATION_LIST_GET"] },
    "m4-verified",
  ),
  write(
    "IP_RESERVATION_LIST_REMOVE",
    0x40c3,
    { area: "reservations", reads: ["IP_RESERVATION_LIST_GET"] },
    "m4-verified",
  ),
  // Network Optimization (docs/protocol/optimization.md, app-derived).
  // The scan's reply is the result; Optimize changes channels and cannot be undone.
  {
    name: "NETWORK_OPTIMIZATION_SCAN",
    opcode: 0x424f,
    kind: "read",
    grade: "m4-read",
    guarded: GUARDED.has(0x424f),
    userAction: true,
  },
  {
    ...write(
      "NETWORK_OPTIMIZATION_OPTIMIZE",
      0x4250,
      {
        area: "optimization",
        disruptive: true,
        reads: ["WIRELESS_GET", "DEVICE_LIST_GET"],
        confirm: "optimize",
        effect: "optimize",
      },
      "m4-verified",
    ),
    noBody: true,
  },
];

const BY_NAME: ReadonlyMap<string, RegistryEntry> = new Map(REGISTRY.map((e) => [e.name, e]));

export function getEntry(name: string): RegistryEntry | undefined {
  return BY_NAME.get(name);
}
