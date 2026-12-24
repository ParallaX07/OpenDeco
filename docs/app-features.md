# Deco app feature inventory (app 3.10.795)

Every screen and setting the Deco Android app 3.10.795 can show, from the app's behaviour (reference only: facts, no code), and checked against what a test Deco M4 (hw v2, fw 1.8.2) answers. `docs/parity.md` is the working map. This file is the evidence behind it.

## How to read this

**Gates.** The app decides what to show from the component list the Deco returns to `COMP_NEGOTIATE` (0x4001). A gate is either "the component is present at a version the app supports", "version ≥ v", "exactly v", or "present with lock bit 1", which is the manager read-only state (the "Currently using a manager account" message). The More menu catalog has 157 rows, each with a label, search key and gate.

**Our fixture under-reports.** The M4 `COMP_NEGOTIATE` fixture was captured with an empty body. It lists only `firmware` v2, `11r` v1 and `vlan` v1. The app sends `{role, username}` and gets the full list. So the **M4** column is judged from:

1. the app's screens (`docs/app-ui-notes.md`): a row the app shows on the M4 means its gate passes;
2. the read sweep (`docs/capabilities.md`): `m4-read`, absent (status 12) or rejected (`error_code 1`, the opcode exists but wants a body);
3. the fixtures.

Values: **yes** (seen in the app on the M4, or the read answers with that data), **likely**, **no** (absent opcode, or a gate for hardware the M4 lacks), **unknown**.

**Local / cloud.** Local means TMP to the Deco. Cloud means the TP-Link NBU cloud or a third-party service.

**Safety.** `denied` means on the denylist in `docs/safety.md`. `guarded` means a typed confirmation and the Ethernet rule apply. Otherwise blank.

Opcode names come from `src/server/deco/opcodes.json`. Names marked `†` are missing from that table and were observed in the app.

## Network tab

| Menu path | App name | Gate | Read / write | Local? | M4 | Safety |
|---|---|---|---|---|---|---|
| Network (home) | Network card, tiles, live ↓/↑, topology, Online Clients | — | 0x400F DEVICE_LIST_GET, 0x400C, 0x4012, 0x4014, 0x4094 | local | yes | |
| Network (home) | TM security card ("Supported by Trend Micro") | `security` | 0x403B SECURITY_INFO_GET | local | likely (0x403B answers) | |
| Network → ⋮ | Reboot Network | `device` | 0x4016 DEVICE_LIST_REBOOT, `{device_list:[{device_id}]}` (`docs/protocol/nodes.md`) | local | yes | guarded |
| Network → ⋮ | Set Main Deco | `device` ≥ 3 | 0x420F DEVICE_GATEWAY_SET `{device_id, cloud_account}` | local (+cloud account) | unknown | denied (moves the gateway role) |
| Network → ⋮ | Change Network Owner | owner | 0x4253 (+cloud) | mixed | — | denied |
| Network → ⋮ | Delete Network | owner | 0x4022 + cloud unbind | mixed | — | denied |
| Node detail | Name, model, IP, firmware, signal, backhaul | — | 0x400F, 0x4094, 0x422F DEVICE_LIST_SPEED_GET; 0x4317 resource (absent), 0x4327 | local | yes | |
| Node detail → Location | Location (Bedroom, Hallway, Kitchen, Living Room, Master Bedroom, Office, Study, Garden, Garage, Front Door, Back Yard, Basement, Family Room, Study Room, Custom) | `device`, not manager-locked; custom name: `different_nickname` / `location_custom` | 0x4003 NICKNAME_SET `{device_id, nickname: enum, custom_nickname: b64?}` | local | yes (the fixture has a `nickname` enum) | |
| Node detail → ⋮ | Reboot (this Deco) | `device` | 0x4016 `{device_list:[{device_id}]}` | local | yes | guarded |
| Node detail → ⋮ | Set as Main Deco | `device` ≥ 3 | 0x420F | local | unknown | denied |
| Node detail → ⋮ | Remove | owner | 0x4217 + cloud | mixed | — | denied |
| Node detail → signal source | Change uplink node | — | read 0x4094, write 0x4091 DEVICE_TOPOLOGY_SET | local | yes (read) | denied (write) |
| Messages (mail icon) | Message centre | — | 0x4028 MESSAGE_LIST_GET, 0x409A ALERT_LIST_GET; push and read state through cloud | mixed | unknown (neither read swept) | |
| `+` | Add Deco / onboarding | — | QS_* | local | — | denied |
| Network ⋮ / System | Quick Wired Setup | `wired_quick_mesh` | 0x40AB† get, 0x40AC† set `{enable}`, 0x40AD† device list `{support_device_list}` | local | no (not in the M4 System list) | |

## Clients

All client writes go through 0x4013 CLIENT_LIST_SET, with a `client_list:[client]` body.

Client fields: `access_time`, `brand`, `client_mesh`, `client_type`, `custom_client_type`, `default_name` (b64), `enable_isolation`, `enable_priority`, `extra_realtime_status`, `first_connected`, `has_set_client_type`, `interface`, `last_online_time`, `link_priority {band:[connection type], band_auto, device_auto, device_id}`, `linked_device_info`, `model`, `online_time`, `owner_id`, `remain_time`, `space_id`, `speed_limit {enable, download{is_custom, speed}, upload{…}}`, `system_version`, `time_period`, `user_set_name_type`, `name` (b64), `mac`, `ip`.

| Menu path | App name | Gate | Read / write | Local? | M4 | Safety |
|---|---|---|---|---|---|---|
| Clients | Online / Offline list, search, sort | — | 0x4012 CLIENT_LIST_GET, 0x4014 | local | yes | |
| Clients → Offline → edit | Remove offline client(s), Clear All | — | 0x4090 CLIENT_LIST_REMOVE `{client_list:[{mac}]}` | local | likely (not swept) | |
| Client detail → name | Rename | — | 0x4013 `name` (b64) + `user_set_name_type: true` | local | yes (**m4-verified**) | |
| Client detail → type | Device type | — | 0x4013 `client_type`, `custom_client_type`, `has_set_client_type: true`; the type list is a bundled asset | local | likely | |
| Client detail → High Priority | Toggle + duration (1 h / 2 h / 4 h / Always) | `qos` / `bandwidth` | 0x4013 `enable_priority` + `remain_time` (-1 / 3600 / 7200 / 14400); `time_period` if qos v2 | local | yes (shown) | |
| Client detail → Family Member | Assign to a parental profile | `parental_control` | 0x4033 PARENT_CTRL_CLIENT_ADD `{owner_id, client_list:[{mac, name b64, client_type}]}`, 0x4034 PARENT_CTRL_CLIENT_REMOVE `{owner_id, client_list:[mac]}` | local | yes | |
| Client detail → Device Isolation | Per-client isolation | `client_isolation` | 0x4013 `enable_isolation` | local | yes (key in 0x4012) | |
| Client detail → Specified Connection | Preferred Deco / band | `client_link` / `client_device` | 0x4013 `link_priority {band, band_auto, device_auto, device_id}` | local | yes (key in 0x4012) | |
| Client detail → Mesh Technology | Per-client roaming | `client_mesh` (manager lock) | 0x4013 `client_mesh` | local | yes (key in 0x4012) | |
| Client detail → Speed Limit | Per-client up/down limit | `speed_limit` | 0x4013 `speed_limit` | local | no (no `speed_limit` key in the M4 0x4012) | |
| Client detail → Traffic | Per-client app traffic | `traffic_usage` | 0x40F5 CLIENT_APP_TRAFFIC_USAGE_GET, 0x40F7 | local | unknown (not swept) | |
| Client detail → Block | Block | `blacklist` | 0x4017 | local | yes (**m4-verified**) | |
| Network Access Control | Allow-list mode | `wifi_access_control` | 0x4401-0x4407 | local | no (0x4401/0x4403/0x4406 absent) | |

## Security tab

The tab has a Norton variant and a HomeShield variant. The M4 shows "Basic protection is in effect", Security Scan, Public IP Lookup, MAC Lookup and Antivirus. Those rows match the HomeShield variant, whose Antivirus is the TM "security" module (0x403B answers on the M4).

| Menu path | App name | Gate | Read / write | Local? | M4 | Safety |
|---|---|---|---|---|---|---|
| Security | Protection status, protected days, DB date | `security` | 0x403B SECURITY_INFO_GET → `{modules_status, db_update, protected_days}` | local | yes | |
| Security → Antivirus | Malicious Content, Intrusion Prevention System, Infected Devices Quarantine | `security` | 0x403C SECURITY_INFO_SET `{modules_status:{malicious_sites_blocking, intrusion_prevention_system, infected_device_prevention_blocking}}`. The enum is `ENABLE`/`DISABLE`, but the M4 read says `"disable"` (wire case unverified) | local | yes | |
| Security → History | Blocked events, Clear All, delete one | `security` | 0x403D get (no body); 0x403E SECURITY_HISTORY_CLEAR (no body); 0x403F SECURITY_HISTORY_REMOVE `{history_list:[event_id]}` | local | yes (0x403D answers, empty) | |
| Security → History detail | Category / rule names | `security` | 0x4201 / 0x4202 `{version:int}` | local | yes (rejected empty; the app sends `version`) | |
| Security → Trusted websites | Whitelist add / remove | `security` | 0x423A get (no body), 0x423B add / 0x423C remove `{whitelist:[{website}]}` | local | unknown (0x423A rejected even though the app sends no body) | |
| Security → DB update | Update now | `security` | 0x4237 | local (Deco calls cloud) | — | denied |
| Security → Security Scan | Scan Now ("Detecting network risks") | `avira_scan` | 0x4263 AVIRA_SCAN_START_SET `{scan_type:["network_security"]}`; 0x4265 result `{scan_type:[…]}`; 0x4264 stop | local TMP (the Deco's own scan may use Avira's service) | likely (0x4265 rejected empty) | |
| Security → Public IP Lookup / MAC Lookup | Lookups | — | not found in the app's local calls | cloud (likely) | — | |
| Security (Avira variant) | Antivirus on/off, web / IoT / intrusion protection, allowed websites | `avira_antivirus` | 0x4261/0x4262, 0x4267/0x4268, 0x4323-0x4325, 0x437B-0x437D | local | no (0x4261/0x4267 rejected, 0x4323/0x437B absent; the M4 uses the TM module) | |
| HomeShield subscription | Service state | — | 0x4280, 0x428F, 0x43C6 (state SETs fed from the cloud) | mixed | — | 0x428F denied |

## Parental Controls tab

The TM family is used whenever none of `avira_family_care(_pro)` or `homecare_parental_control(_pro)` are present. It applies to the M4: 0x4029 answers and 0x40E1 is absent. Owner `name` is b64.

| Menu path | App name | Gate | Read / write | Local? | M4 | Safety |
|---|---|---|---|---|---|---|
| Parental Controls | Profile list | `parental_control` | 0x4029 OWNER_LIST_GET → `{owner_list, block_website_max_count, is_ipv6_client_support}` | local | yes | |
| Profile list | Pause internet | `parental_control` | 0x402E PARENT_CTRL_INTERNET_BLOCK `{owner_id, internet_blocked}` | local | yes | |
| Create a Profile | Name, age range, avatar, devices, defaults | `parental_control` | 0x402A OWNER_LIST_ADD `{owner_list:[owner]}`. The body carries `bed_time` defaults 1320→420, `time_limits` 120 min, `workday` 31, `weekend` 96, `filter_level`, `client_list`. The avatar and age wheel are app-local | local | yes | |
| Profile → Edit | Rename | | 0x402C OWNER_MODIFY `{owner_id, name}` | local | yes | |
| Profile → Devices | Add / remove | | 0x4033 / 0x4034 | local | yes | |
| Profile → Delete | Delete profile | | 0x402B OWNER_LIST_REMOVE `{owner_list:[owner_id]}` | local | yes | |
| Profile → Filter Content | Filter level (Tyke / Pre-teen / Teen / Adult), categories | | 0x402C `{owner_id, filter_level, filter_level_detail:{categories_list, website_list}}`; defaults 0x4035 (no body) | local | yes (0x4035 answers) | |
| Profile → Filter Content | Default site lists | | 0x403A DEFAULT_WEBSITE_APP_GET `{start_index, version, version_list}` | local | yes (rejected empty; needs this body) | |
| Profile → Blocked Content | Add / remove website | | 0x4030 PARENT_CTRL_WEBSITE_BLOCK / 0x4236 PARENT_CTRL_WEBSITE_UNBLOCK `{owner_id, website}` | local | yes | |
| Profile → Bedtime | School nights / weekends | `parental_control` (≥2 "School nights" label, ≥5 day groups) | 0x402C `{owner_id, workday, weekend, bed_time:{enable_workday_bed_time, enable_weekend_bed_time, workday_bed_time_begin/end, weekend_bed_time_begin/end}, time_limits}` | local | yes | |
| Profile → Time Limits | Daily limits | as above | 0x402C `time_limits:{enable_workday_time_limit, enable_weekend_time_limit, workday_daily_time, weekend_daily_time}` | local | yes | |
| Profile → Insights | Time online, top sites | `parental_control` (≥6 label) | 0x402D OWNER_GET `{owner_id}`, 0x402F PARENT_CTRL_INSIGHTS_GET `{owner_id}` | local | yes (both rejected empty; need `owner_id`) | |
| Profile → History | Visited sites, Clear All | ≥4 for Clear All | 0x4031 PARENT_CTRL_HISTORY_GET `{owner_id}`; 0x4220 PARENT_CTRL_INSIGHTS_REMOVE `{owner_list:[owner_id]}` | local | yes (0x4031 rejected empty) | |
| HomeCare / Avira parental | Family time, Pro filters | `homecare_*`, `avira_family_care*` | 0x40E1…, 0x4270… | local | no | |

## More tab

Tiles: Deco Lab is always first, at most four tiles show, and an odd count drops the last one. The list rows come from the More menu catalog.

| Menu path | App name | Gate | Read / write | Local? | M4 | Safety |
|---|---|---|---|---|---|---|
| More | Search for a feature | — | app-side index | app | yes | |
| More tile | Deco Lab | none | four cards, listed in the next four rows | — | yes | |
| Deco Lab | VPN client guide card | `vpn_client` + region | opens VPN Client | local | likely | |
| Deco Lab | Wi-Fi Coverage Heatmap | cloud canary flag | floor plans in the cloud; RSSI via 0x4410-0x4413† | mixed | no (cloud gate) | |
| Deco Lab | AI Adaptive Wi-Fi | `ai_adaptive_wifi` ≥ 2 | 0x4414†, 0x4415† | local | no | |
| Deco Lab | Wi-Fi assistant ("Wi-Fi Toolkit") | none | downloadable React Native module | app/cloud download | — | |
| More tile | Monthly Report | `monthly_report` | 0x40E0 MONTHLY_REPORT_GET (null body) → array of `{year, month, calculat_daily_clients, calculate_daily_flow, network_optimization, parental_control, security, iot_device_status, shortcut_automation}` | **local** | yes (shown; 0x40E0 not swept) | |
| Monthly Report → settings | Report on/off, clear | `monthly_report_mgr` | 0x4222 get, 0x4223 MONTHLY_REPORT_MGR_SET `{enable}`; 0x4221 MONTHLY_REPORT_REMOVE (null) | local | likely | |
| More (hidden tile) | Traffic Usage | `traffic_usage` | 0x40F2 `{period_mode, start_date, end_date, start_index, amount}`, 0x40F3/0x40F4 `{enable}` | local | unknown (no tile in this build) | |
| More tile | ECO Mode | `eco_mode` and not `eco_mode_advanced` | 0x43C0 / 0x43C1 ECO_MODE_SETTINGS_SET `{enable, has_set_eco_mode, duration{…}, power_mode{schedule_mode, type, time_begin, time_end}}` (React Native screen) | local | yes | |
| ECO Mode | Wi-Fi Schedule (inside the ECO screen) | `wifi_schedule` | 0x43C2 / 0x43C3 `{enable, enable_band2_4, has_set_wifi_schedule, time_begin, time_end}` | local | yes (reads; no separate row on the M4) | |
| More tile | ECO Mode (advanced) | `eco_mode_advanced` | 0x43C7-0x43CF | local | no (0x43CA absent) | |
| More tile | QoS | `bandwidth` (manager lock applies) | 0x4219 / 0x421A BANDWIDTH_SET `{enable, bandwidth_mode (speedtest/custom), upstream_bandwidth, downstream_bandwidth, network_services}`; 0x4036 / 0x4037 QOS_MODE_SET `{qos_mode, custom_detail}` | local | yes | |
| More tile | Speed Test / Connectivity Check | `speed_test` (the tile gate is constant false) | 0x4010, 0x4011 SPEEDTEST_START `{is_auto, type, select_server_id(_list)}`, 0x4228 | local, but the test needs the cloud | no tile | |
| More → Wi-Fi Settings | SSID, password, security, bands, hide | `wireless` | 0x4009 / 0x4008 WIRELESS_SET (partial) | local | yes | main = guarded |
| Wi-Fi Settings → Advanced | Channel settings, channel width | `bandwidth_switch` etc. | 0x4008 `radio.channel`; 0x42F0 / 0x42F1 BANDWIDTH_SWITCH_INFO_SET, 0x42F2 result | local | no row on the M4 (0x42F0 reads) | |
| Wi-Fi Settings → Advanced | Wireless isolation, congestion relief, channel limits | `wireless_isolation`, … | 0x43FC CONGESTION_RELIEF_SET, 0x4391 CHANNEL_LIMITS_SETTINGS_SET | local | no (not shown) | |
| More → Guest Network | On/off, SSID, password, duration | `wireless` + not locked (v8) | 0x4008 `guest{…}` partial | local | yes (**m4-verified**) | |
| Guest Network | Bandwidth limit | `wireless_guest_network_limit` | 0x4008 `guest.bandwidth_limit {enable, up, down}` | local | likely (key in the M4 read) | |
| Guest Network | Device isolation | `guest_client_isolation` | 0x4008 `guest.host_isolation` | local | likely (key in the M4 read) | |
| More → IoT Network | On/off, SSID, password, WPA3, VLAN | `wireless_iot` | 0x4008 `iot{enable, ssid, password, encryption_mode, enable_wpa3, need_set_vlan, vlan_id, has_set}` | local | yes | |
| More → WPS | Push button per Deco | `wps` | 0x4215 / 0x4216 WPS_SET `{wps_list:[{device_id, wps_state…}]}` | local | yes | guarded |
| More → Internet Connection | IPv4, IPv6, firewall rules | `wan`, `firewall_ipv6` | see `docs/protocol/` | local | yes | guarded |
| More → Block List | Blocked clients | `blacklist` and not `wifi_access_control` | 0x4018 / 0x4019 | local | yes | |
| More → Device Isolation | Global isolation + device list | `client_isolation` and not (avira_antivirus + avira_scan) | 0x4302 / 0x4303 CLIENT_ISOLATION_SET `{enable}`; per-device via 0x4013 | local | yes | |
| More → Network Optimization | Scan → Optimize | `network_optimization` and not `avira_scan` | 0x424F NETWORK_OPTIMIZATION_SCAN → `{need_optimize, optimize_item{channel}, scan_time, optimize_time}`; v2 polls 0x4295 NETWORK_OPTIMIZATION_INFO_GET; 0x4250 NETWORK_OPTIMIZATION_OPTIMIZE (null). The before/after channel comes from 0x4009 | local | yes (shown; opcodes not swept) | channel change: disruptive |
| Network Optimization | Auto-optimize schedule | `network_optimization_schedule` | 0x426A get, 0x4269 set `{enable, mode: every_day/every_week, optimize_time, workday}` | local | unknown | |
| More → Network Optimization (Avira) / AI Wi-Fi Optimizer | Performance optimisation | `avira_scan` / `anti_interference` | 0x4263/0x4265/0x4266; 0x4421-0x4424† | local | no | |
| More → VPN → VPN Server | OpenVPN / PPTP / WireGuard servers, accounts | `vpn_server` | 0x4360 info; 0x4361 VPN_SERVER_GET `{type}`; 0x4362-0x4368 add/remove/modify server and accounts; 0x4369/0x436A cert; 0x436B-0x436E WireGuard | local | yes (0x4360 answers; 0x4361 needs `type`) | |
| More → VPN → VPN Client | Enable, kill switch, client access, server list | `vpn_client` | 0x4370 / 0x4371 VPN_CLIENT_INFO_SET; 0x4372-0x4375 server list add/remove/modify | local | yes | |
| VPN Client | NordVPN / Surfshark sign-up | `vpn_client` | vpn-guide cloud | cloud | — | |
| More → Connection Notifications | New-device alerts | not AP / bridge | NBU notification settings | cloud | — | |
| More → Managers | Managers | `manager` | invite via cloud lookup; 0x422A / 0x4247 / 0x4248 | mixed | — | denied |
| More → LED Control | Always On / Off / Night Mode | `led` | 0x401A / 0x401B AUTO_LED_SET; 0x42F7 category (absent) | local | yes (**m4-verified**) | |

## System

| Menu path | App name | Gate | Read / write | Local? | M4 | Safety |
|---|---|---|---|---|---|---|
| System | Node cards | `device` | 0x400F | local | yes | |
| System → System Time | Time zone, time | `system_time` | 0x427C / 0x427D `{tz_region, time, timezone}` | local | no (0x427C absent; no row) | guarded |
| System → Update Deco | Firmware, auto update window | `firmware` | 0x401C / 0x401D / 0x401E / 0x4205 / 0x4235 / 0x4301; auto update 0x427E / 0x427F `{enable_auto_update, time_begin, time_end}` | local (Deco downloads from the cloud) | yes (screen); 0x427E absent | 0x401D / 0x4205 denied, 0x427F guarded |
| System → Reboot Deco | Pick nodes, reboot | `device` | 0x4016 | local | yes | guarded |
| System → Reboot Schedule | Enable, day, time | `reboot_schedule` | 0x42E0 / 0x42E1 REBOOT_SCHEDULE_SET `{enable, setting:{mode, day, time}}` | local | yes | guarded |
| System → Client Identification | Fing privacy consent | `client_fing` + pp ≥ 2 | 0x4385 / 0x4386 | local | no (0x4385 absent) | |
| System → Backup | Config backup | owner + `config_backup` | 0x43EA CONFIG_BACKUP_GET, 0x43EB / 0x43ED restore `{config_file, pin}`; the backup list lives in the cloud | mixed | yes (row shown) | denied |
| System → Quick Wired Setup | Wired auto-mesh | `wired_quick_mesh` | 0x40AB† / 0x40AC† / 0x40AD† | local | no (no row) | |
| System → Network Nickname | Network name | none | NBU cloud (set/get) | **cloud** | — | |

## More → Advanced

The order is sorted by category (NETWORK, BRIDGE, IP, LAN, WIRELESS, CONTROL, PORT), then by catalog position. The M4 rows are the ones in `docs/app-ui-notes.md`.

| Menu path | App name | Gate | Read / write | Local? | M4 | Safety |
|---|---|---|---|---|---|---|
| Advanced | Operation Mode | `operation_mode` | 0x40A0 / 0x40A1 | local | yes | denied |
| Advanced | WAN Port | `fixed_wan_port` | 0x4242 / 0x4243 | local | yes | guarded |
| Advanced | Static Routing | `route_static` | 0x4294 list, 0x4298 system routes, 0x4299 ROUTE_STATIC_ADD, 0x4296 remove, 0x4297 modify | local | yes | |
| Advanced | IPTV/VLAN | `vlan` ≥ 3 / `iptv` | 0x4224 / 0x4225, 0x420D / 0x420E; IPTV NAT 0x405B-0x4069 | local | yes | guarded |
| Advanced | MAC Clone | `mac_clone` | 0x4226 / 0x4227, 0x4293 | local | yes | guarded |
| Advanced | DDNS | `ddns` ≥ 2 | 0x40D0 / 0x40D1 DDNS_SET | local | yes | |
| Advanced | WAN Port Speed | `speed_negotiation` | 0x4321 / 0x4322 | local | no row | |
| Advanced | Firewall & DoS Protection | `tpg_security` | 0x42F3 / 0x42F4 | local | no (0x42F3 absent) | |
| Advanced | DMZ | constant false | 0x4328 / 0x4329 | local | no (hidden in this build) | |
| Advanced | DoH & DoT | `doh_dot` | 0x43D0 / 0x43D1, 0x43D3 test | local | no (0x43D0 absent) | |
| Advanced | WOL | `wake_on_lan` | 0x43F6-0x43F9 | local | no row | |
| Advanced | LAN IP | `lan_ip` | 0x4211 / 0x4212 | local | yes | guarded |
| Advanced | IP & MAC Binding | `ip_mac_binding` | 0x43F0-0x43F4 | local | no row | |
| Advanced | DHCP Server | `dhcp` | 0x4213 / 0x4214 | local | yes | guarded |
| Advanced | Smart DHCP | `smart_dhcp` | 0x4092 / 0x4093 | local | no row (0x4092 reads) | guarded |
| Advanced | Address Reservation | `ip_reservation` ≥ 2 | 0x40C0-0x40C3 | local | yes (**m4-verified**) | |
| Advanced | Wireless Network Mode (backhaul optimisation) | `backhaul_optimization` | 0x4318 / 0x4319 | local | no (0x4318 absent) | |
| Advanced | Bandwidth Enhancement | `wireless_bandwidth_enhance` | 0x4251 / 0x4252 `{enable_ht160}` | local | no row (0x4251 reads `"1"`) | |
| Advanced | Fast Roaming | `11r` | 0x4208 / 0x4209 | local | yes (**m4-verified**) | |
| Advanced | Beamforming | `beamforming` | 0x421B / 0x421C | local | yes (**m4-verified**) | |
| Advanced | OFDMA/MU-MIMO, Smart Antennas, Preamble Puncturing, AFC, MLO, Backhaul Aggregation, EasyMesh, Dedicated Backhaul | per component | 0x43B5 / 0x43B6, 0x43A0, 0x4392, 0x4376, 0x43B0 | local | no (absent or Wi-Fi 6/7 only) | |
| Advanced → NAT Forwarding | Port Forwarding | `port_forwarding` ≥ 2 | 0x40B0-0x40B3 | local | yes | |
| Advanced → NAT Forwarding | SIP ALG | `sip_alg` (v1) | 0x421D / 0x421E SIP_ALG_SET | local | yes | |
| Advanced → NAT Forwarding | UPNP | `upnp` | 0x424A / 0x424B UPNP_SET | local | yes | |
| Advanced (other models) | Combo Port, DSL, LTE / NR / hotspot / hybrid-mesh backup, Bridge Type/Port, Amazon FFS, Telephony, SMS, Voicemail, USB Sharing, Time Machine, PIN, Tap to Connect, Alexa, Mounting Guide, Deco Placement, External Antennas, AI QoS, DPI QoS | per component | various | mostly local | no (no hardware / no row) | |

## Smart home (not shown on the M4)

| Menu path | App name | Gate | Read / write | Local? | M4 | Safety |
|---|---|---|---|---|---|---|
| IoT tab | Spaces, IoT owners, Shortcuts (one-click scenes), Automations | `automation`, `one_click`, `iot_*` | 0x4050-0x4054, 0x4060, 0x4070-0x407A, 0x4080-0x408E | local (the device control uses cloud integrations) | no tab on the M4 (the reads answer with empty lists) | |

## Rejected reads with a known app body

Of the 37 opcodes that answered `error_code 1` to an empty body, the app sends these bodies:

| Opcode | App body |
|---|---|
| 0x402D OWNER_GET, 0x402F PARENT_CTRL_INSIGHTS_GET, 0x4031 PARENT_CTRL_HISTORY_GET | `{owner_id}` |
| 0x403A DEFAULT_WEBSITE_APP_GET | `{start_index:0, version:int, version_list:[int]}` |
| 0x4201 SECURITY_CATEGORY_LIST_GET, 0x4202 SECURITY_RULE_LIST_GET | `{version:int}` |
| 0x4265 AVIRA_SCAN_INFO_GET | `{scan_type:["network_security" \| "network_quality" \| "client_security"]}` |
| 0x4361 VPN_SERVER_GET | `{type: vpnType}` |

No body source was found for the rest (including 0x423A, 0x4261 and 0x4267, which the app sends with no body). They are probably components the M4 doesn't have.

## Summary: local, M4-likely, not yet in parity.md when inventoried

Each item was added to `docs/parity.md` with the source "app 3.10.795" (items 17 and 18 as evidence on existing rows).

1. Node Location (nickname enum or custom): 0x4003. **Cosmetic.**
2. Reboot a single Deco from node detail: 0x4016. **Guarded.**
3. Remove offline clients / Clear All: 0x4090. **Reversible-ish** (the history is lost, and the client returns when it reconnects).
4. Client device type: 0x4013 `client_type` + `custom_client_type` + `has_set_client_type`. **Cosmetic.**
5. Messages: 0x409A alert list, **read only**. 0x4028 is `cloud/message/read`: it may mark messages as read, so it is not a plain read.
6. Antivirus module toggles: 0x403C. **Reversible.**
7. Security history Clear All / delete one: 0x403E / 0x403F. **Reversible-ish** (destructive to history only).
8. Security history category and rule names: 0x4201 / 0x4202 `{version}`. **Read.**
9. Trusted websites (security whitelist): 0x423A-0x423C. **Reversible** (M4 support unknown).
10. Security Scan (Deco-side scan): 0x4263 / 0x4265 / 0x4264. **Reversible** (read-like action).
11. Parental Pause internet: 0x402E. **Reversible.**
12. Parental Insights and History, history Clear All: 0x402D / 0x402F / 0x4031, 0x4220. **Read**, plus a history clear.
13. Monthly Report data from the Deco itself: 0x40E0, and the report setting 0x4222 / 0x4223. **Read**, plus a **reversible** toggle.
14. Guest Network Device Isolation: 0x4008 `guest.host_isolation`. **Reversible.**
15. Network Optimization auto schedule: 0x426A / 0x4269. **Reversible** (M4 unknown).
16. VPN Server and VPN Client writes: 0x4361-0x436E, 0x4371-0x4375. **Reversible.** The VPN client can cut the internet path: **disruptive**.
17. Static Routing add/modify/remove: 0x4299 / 0x4297 / 0x4296. **Reversible.** The row already existed, so only the opcodes were added as evidence.
18. Set Main Deco 0x420F: not local-safe. Recorded as **won't do (safety)** and added to the denylist.
