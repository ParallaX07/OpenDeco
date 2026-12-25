// The write areas DECO_WRITES accepts (src/server/env.ts); any other name stops the server from
// starting. Shared so the UI can only ever suggest an area that exists.

// Write areas the gate knows (src/server/gate/). `led` is the first: the
// harmless canary. Add an area here only when its Test Gate has passed.
// `ipv6`: IPV6_SET m4-verified 2026-12-08 (guarded: typed word every call).
// `ipv6-firewall`: one TCP, UDP or All rule added, one removed: m4-verified 2026-12-24 (jobs
// 129-134). Editing a rule in place is verified too (jobs 135-137).
// `clients` (rename, block, unblock) and `reservations`: m4-verified 2026-12-09
// (jobs 14-20); Mesh Technology and Specified Connection (Auto, or where the client is now):
// 2026-12-22 (jobs 105-110). Device type and other pins stay refused. Device Isolation: m4-verified
// (jobs 116-119): on only with an empty list, a device's flag only while the switch is on.
// `wifi`: m4-verified 2026-12-09: WIRELESS_SET (guest, main name/password, hide, 2.4 GHz band),
// Fast Roaming and Beamforming, and (2026-12-22) the guest bandwidth limit and Allow Local Access,
// both sent only while the Guest Network is off, and the IoT Network (WPA2; never 5 GHz on). Main security and the 5 GHz band stay refused per shape; the Wi-Fi
// schedule is still upstream-verified only (the gate refuses it).
// `wan`: IPV4_SET (Internet Connection -> IPv4), in ENABLED_GUARDED since 2026-12-19. Ignore
// Ping, PPPoE settings and DNS are m4-verified (jobs 52-57); MTU changes and the other types
// are refused per shape until verified.
// `mac-clone`, `wan-port`, `iptv`: the Advanced writes under Internet Connection (app-derived
// bodies, never run on any Deco): switchable, but their opcodes are not in ENABLED_GUARDED and
// every shape is below m4-verified, so the gate refuses all of it.
// `nat` (Port Forwarding, UPnP, SIP ALG) and `routes` (Static Routing): m4-verified on 2026-12-21
// (jobs 62-76), so the panel sends them once the area is enabled. `ddns` (turn-off only) stays
// `inferred`: the gate refuses it.
// `lan` (LAN IP, DHCP Server): guarded, watched writes; their opcodes are in ENABLED_GUARDED since
// 2026-12-21 (commit bdf2636) but the bodies stay graded per shape (gate/lanBody.ts), and the gate
// refuses any shape below m4-verified.
// `eco` (ECO Mode): on (all_day) and off are m4-verified (2026-12-22); a time change is refused.
// `wps` (WPS): every shape is below m4-verified and WPS_SET is not in ENABLED_GUARDED, so the
// gate refuses all of it.
// `reboot`: one satellite Deco, m4-verified (job 111, 2026-12-22), guarded with the word `reboot`
// every time; the main Deco and several at once are refused.
// `optimization` (Network Optimization): the scan is m4-read and Optimize m4-verified
// (2026-12-22), so the panel sends both once the area is enabled.
// `qos` (bandwidth): m4-verified with QoS on before and after (jobs 124-125, 2026-12-23), so the
// panel changes the rates while QoS is on; turning QoS on or off is refused (gate/qosBody.ts).
// `report` (the Monthly Report switch): `upstream-verified`, refused until a live run.
export const WRITE_AREAS = [
  "led",
  "ipv6",
  "ipv6-firewall",
  "clients",
  "reservations",
  "wifi",
  "eco",
  "wps",
  "wan",
  "mac-clone",
  "wan-port",
  "iptv",
  "nat",
  "ddns",
  "routes",
  "lan",
  "nodes",
  "reboot",
  "reboot-schedule",
  "optimization",
  "qos",
  "report",
] as const;
export type WriteArea = (typeof WRITE_AREAS)[number];

// What the setup offers, in its order (from harmless to risky): the areas with a change the
// gate really sends. The others are accepted by DECO_WRITES, but every real change is refused.
export const SETUP_AREAS = [
  "led",
  "clients",
  "nodes",
  "reservations",
  "eco",
  "qos",
  "optimization",
  "wifi",
  "ipv6-firewall",
  "nat",
  "routes",
  "reboot",
  "lan",
  "wan",
  "ipv6",
] as const satisfies readonly WriteArea[];
export type SetupArea = (typeof SETUP_AREAS)[number];
