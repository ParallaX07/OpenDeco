# Deco app parity map

**Goal: 100% feature parity, plus more.** Every feature the app has on an M4 that can work locally ships; the UI only needs to be familiar, not identical. Every Deco app screen on the M4 → our screen. The menu tree and row order follow the app (`docs/app-ui-notes.md`). Read opcodes were checked on a test M4 (fw 1.8.2) on 2026-12-08 (`docs/capabilities.md`). Write opcodes are the app-table neighbours, `upstream-verified` where an upstream proved them, otherwise `research` (a protocol note is needed before any code).

**App inventory (2026-12-19):** `docs/app-features.md` lists every screen in the Deco app 3.10.795, with gates, opcodes and bodies. Rows marked "app 3.10.795" came from it.

Status: `todo` · `read` (shown) · `done` (read + verified writes) · `won't do` (reason) · `not on M4` · `need screenshot` (screen not captured yet).

## Network tab

| Screen | Setting / content | Read (M4) | Write | Status |
|---|---|---|---|---|
| Network (home) | Network name, Wi-Fi / Guest tiles, status line, live ↓/↑, topology, Online Clients (N) | 0x400F, 0x400C, 0x4004, 0x4012, 0x4094 | — | read (Overview: status, ↓/↑, topology, online clients, masked WAN IP; network name and Wi-Fi/Guest tiles not on this screen) |
| Network detail | Status, client count, Download/Upload, node list (Main tag, clients, backhaul) | 0x400F, 0x4012 | — | read (merged into Overview: node list with Main tag, clients, backhaul) |
| Network detail → ⋮ → Reboot Network | Reboot all nodes | — | 0x4016 (guarded). app 3.10.795: `{device_list:[{device_id}]}`, every node in one request (`docs/protocol/nodes.md`) | not available yet: it includes the main Deco (reason shown, use the Deco app) |
| Network detail → ⋮ → Set Main Deco / Change Network Owner / Delete Network | — | — | denied. app 3.10.795: Set Main Deco is 0x420F DEVICE_GATEWAY_SET `{device_id, cloud_account}`, which is denied; Change Owner 0x4253 and Delete 0x4022 also call the cloud | won't do (mesh/account risk) |
| Node detail (tap a node) | Name, model, IP, firmware, signal, rename | 0x400F | 0x4003. app 3.10.795: the "rename" is the Location picker: `{device_id, nickname, custom_nickname}`, `nickname` one of bedroom, hallway, kitchen, living_room, master_bedroom, office, study, garden, garage, front_door, back_yard, basement, family_room, study_room, custom | need screenshot |
| Node detail → Location | Location presets only; a custom name set in the Deco app is shown, never changed | 0x400F (`nickname`) | 0x4003 NICKNAME_SET (cosmetic; m4-verified) | built, live-tested 2026-12-22; garden, garage, front_door, back_yard not offered |
| Node detail → ⋮ → Reboot | Reboot this Deco | — | 0x4016 `{device_list:[{device_id}]}` (guarded) | built for a satellite (m4-verified 2026-12-22; area `reboot`, word `reboot`); main Deco not available yet |
| Node detail → ⋮ → Remove / Set as Main Deco / signal source | — | 0x4094 | 0x4217 (denied), 0x420F (denied), 0x4091 topology set (denied) | won't do (safety; app 3.10.795) |
| Clients (list) | Online (sortable, searchable), Offline Clients (N) | 0x4012 | — | read (search, sort, offline section). Online rows also show the IPv4 and first IPv6 address (0x4234, its own slow read; none while IPv6 is off), and search matches IPv6 |
| Clients → Offline → edit | Remove offline clients, Clear All | 0x4012 | 0x4090 CLIENT_LIST_REMOVE `{client_list:[{mac}]}` (inferred) | built but refused by the panel: not tried on the test M4 and it has no undo; use the Deco app. Clear All is never run |
| Client detail | Name/type (rename), node + band, MAC, IP, private-MAC banner, ↓/↑, signal | 0x4012, 0x4014, 0x423D | 0x4013 (rename **m4-verified**, jobs 17-18; device type inferred, refused) | done: rename on the Deco, local alias/notes/tags (panel only), reservation row, block, every IPv6 address (0x4234). Device type change built but refused by the panel: not tried on the test M4. app 3.10.795: type change is 0x4013 with `client_type`, `custom_client_type`, `has_set_client_type: true` |
| Client detail → High Priority | Toggle (+ duration in QoS) | 0x4012, 0x4219 | 0x4013 (X60 shape; answers -3501 until QoS bandwidth is set) | done for 1 hour and off (m4-verified, jobs 126-127); needs QoS on with a bandwidth set. Always, 2 and 4 hours are shown disabled: not tried, use the Deco app |
| Client detail → Family Member | Assign to a parental profile | 0x4029 | research. app 3.10.795: 0x4033 PARENT_CTRL_CLIENT_ADD `{owner_id, client_list:[{mac, name b64, client_type}]}`, 0x4034 PARENT_CTRL_CLIENT_REMOVE `{owner_id, client_list:[mac]}` | todo |
| Client detail → Device Isolation | Per-client isolation | 0x4302 | app-derived, `docs/protocol/clients.md`: 0x4013 partial with `enable_isolation` (m4-verified, jobs 117-118) | done; changeable while the Device Isolation switch is on. Isolating: an online client that is not this device, the panel host, a Deco unit or Protected |
| Client detail → Specified Connection | Preferred Deco (Auto / node), Preferred band (Auto / 2.4 / 5) | research (not in the read sweep) | app-derived, `docs/protocol/clients.md`: 0x4013 with `link_priority {band:[…], band_auto, device_auto, device_id}`, gate `client_link` / `client_device` | done: Auto, and a pin of both the Deco and band the client uses now (m4-verified, jobs 108-110); other pins are disabled (not tried on this Deco, use the Deco app); a pin asks for a typed word, Auto is always allowed |
| Client detail → Mesh Technology | Per-client roaming on/off | 0x4012 (`client_mesh`) | app-derived, `docs/protocol/clients.md`: 0x4013 with `client_mesh` | done (m4-verified, jobs 105-107) |
| Client block (from the list's block-list icon / client) | Block | 0x4018 | 0x4017 (**m4-verified**, job 19) | done (refused for this device, the panel host, Deco nodes and the gateway) |
| Messages (mail icon) | Router notifications | — | — | won't do (cloud push) |
| Messages → local list | Message and alert list kept by the Deco | 0x4028 MESSAGE_LIST_GET, 0x409A ALERT_LIST_GET (not swept) | — | not built: 0x409A is absent on the M4 (2026-12-22); 0x4028 was never read or sent, because reading it may mark messages as read |
| `+` Add device | Onboarding | — | denied (QS_*) | won't do (onboarding) |

## Security tab

| Screen | Setting / content | Read (M4) | Write | Status |
|---|---|---|---|---|
| Security | Protection status, history | 0x403B, 0x403D | —. app 3.10.795: the M4 shows the HomeShield screen, and its Antivirus is the TM `security` module | won't do; no Security tab. The two reads stay for live:snapshot |
| Security → Antivirus | Malicious Content, Intrusion Prevention System, Infected Devices Quarantine | 0x403B | 0x403C SECURITY_INFO_SET `{modules_status:{malicious_sites_blocking, intrusion_prevention_system, infected_device_prevention_blocking}}` (enum case unverified; inferred) | won't do |
| Security → History | Clear All, delete one, category names | 0x403D; 0x4201 / 0x4202 with `{version}` | 0x403E SECURITY_HISTORY_CLEAR, 0x403F SECURITY_HISTORY_REMOVE `{history_list:[event_id]}` | won't do |
| Security → Trusted websites | Whitelist | 0x423A (rejected on the M4) | 0x423B / 0x423C `{whitelist:[{website}]}` | not on M4 (0x423A refused twice, 2026-12-08 and 2026-12-22, with the app's own empty body) |
| Security → Security Scan | Scan Now (Deco-side network security scan) | 0x4265 `{scan_type:["network_security"]}` | 0x4263 AVIRA_SCAN_START_SET `{scan_type:[…]}`, 0x4264 stop | not on M4 (0x4265 refused with the app's own body, 2026-12-22) |
| Security Scan / Public IP Lookup / MAC Lookup / Antivirus | — | — | — | won't do (cloud services); Antivirus: won't do. app 3.10.795: Security Scan and Antivirus are local TMP (rows above); no local Public IP / MAC Lookup calls were found, so they stay cloud |

## Parental Controls tab

| Screen | Setting / content | Read (M4) | Write | Status |
|---|---|---|---|---|
| Parental Controls (empty state / list) | Profiles list, Create a Profile | 0x4029 | research. app 3.10.795: create 0x402A OWNER_LIST_ADD `{owner_list:[owner]}` | todo |
| Parental Controls → profile row | Pause internet | 0x4029 (`internet_blocked`) | 0x402E PARENT_CTRL_INTERNET_BLOCK `{owner_id, internet_blocked}` | todo (app 3.10.795) |
| New Profile → Select Devices | Name, age range (0-7 / 8-12 / 13-17 / 18+), avatar → device checklist | 0x4029, 0x4012 | research. app 3.10.795: name b64 and `client_list` go in the 0x402A body; age maps to `filter_level`; the avatar is app-local only | todo |
| Profile detail | Devices, Edit Profile, Delete Profile | 0x4029 | research. app 3.10.795: rename 0x402C `{owner_id, name}`, devices 0x4033 / 0x4034, delete 0x402B `{owner_list:[owner_id]}` | todo |
| Profile → Blocked Content | Keywords / websites | 0x4029 | research. app 3.10.795: 0x4030 block / 0x4236 unblock `{owner_id, website}` | todo |
| Profile → Web Filter (Filtered Content) | Filter level + categories (Adult Content, Download, Games, Media, Online Communication, Pay to Surf, Social Networking) | 0x4035 | research. app 3.10.795: 0x402C `{owner_id, filter_level, filter_level_detail:{categories_list, website_list}}`; default lists 0x403A `{start_index, version, version_list}` | todo |
| Profile → Bedtime | School nights, Weekends, or separate weekdays/weekends | 0x4029 | research. app 3.10.795: 0x402C `{owner_id, workday, weekend, bed_time:{…}, time_limits:{…}}` | todo |
| Profile → Time Limits | Weekdays, Weekends daily limit | 0x4029 | research. app 3.10.795: same 0x402C body, `time_limits:{enable_workday_time_limit, enable_weekend_time_limit, workday_daily_time, weekend_daily_time}` | todo |
| Profile → Insights | Time online, top websites | 0x402D `{owner_id}`, 0x402F `{owner_id}` (rejected empty) | — | todo (app 3.10.795) |
| Profile → Insights → History | Visited websites, Clear All | 0x4031 `{owner_id}` (rejected empty) | 0x4220 PARENT_CTRL_INSIGHTS_REMOVE `{owner_list:[owner_id]}` (parental_control ≥ 4) | todo (app 3.10.795) |

## More tab (in app order)

| Screen | Setting / content | Read (M4) | Write | Status |
|---|---|---|---|---|
| Search for a feature | Search over our menu | — | — | done: the More search filters our menu, including nested items |
| Deco Lab | — | — | — | not built (shown "not on this Deco"). Proposal: nothing to add; its only local card is a guide to VPN Client, which is not built |
| Monthly Report | Connected devices per day, new devices, traffic total + top devices | 0x40E0 | — | built: the Deco's own report, read when opened. Flow unit (KB, 1024) unconfirmed on our M4 |
| Monthly Report → settings | Report on/off, clear reports | 0x40E0, 0x4222 | 0x4223 MONTHLY_REPORT_MGR_SET `{enable}`, 0x4221 MONTHLY_REPORT_REMOVE | on/off built but refused by the panel: a test could lose the saved months. Clear (0x4221) not built: irreversible, no body |
| ECO Mode | On/off, all day or custom times (low_power only); Wi-Fi Schedule inside | 0x43C0, 0x43C2 | 0x43C1 (read-modify-write, `docs/protocol/eco.md`), 0x43C3 | built: on/off (m4-verified, 2026-12-22). The custom time is shown read-only and turning it on over a custom time is refused (never run). Wi-Fi Schedule read-only |
| QoS | Enable, device priority + duration | 0x4036, 0x4219 | 0x4037, 0x421A (upstream X60). app 3.10.795: 0x421A `{enable, bandwidth_mode, upstream_bandwidth, downstream_bandwidth, network_services}`, 0x4037 `{qos_mode, custom_detail}`; the manager message is the `bandwidth` component's lock bit | done: changing the bandwidth while QoS is on (m4-verified, jobs 124-125) and High Priority for 1 hour or off (jobs 126-127). Turning QoS on or off is not tried: the switch is read-only, use the Deco app. QoS mode `0x4037` not on M4: its read has no current mode, so a write could not be undone |
| Wi-Fi Settings | SSID, password, Security, Advanced, Share Wi-Fi (QR) | 0x4009 | 0x4008 (guarded for main) | built (name, password, Hide Network, Band 2.4 GHz m4-verified; Security change and the 5 GHz band toggle parked to 11) |
| Wi-Fi Settings → Advanced | Security (WPA2), Band, Hide Network | 0x4009 | 0x4008 | built (Hide Network, 2.4 GHz band); Security (wpa2 / wpa2+wpa) and the 5 GHz band toggle parked to 11: never run on the M4 |
| Guest Network | On/off, SSID, password, security, duration, bandwidth | 0x4009 (`guest`) | 0x4008 partial (m4-verified). Bandwidth limit: the app's form with `guest.bandwidth_limit` in Kbps, 1 Mbps = 1000 (m4-verified) | built (on/off, name, password, security, duration, bandwidth limit) |
| Guest Network → Allow Local Access | Keep guests off the home network (`host_isolation`, inverted). Isolating guests from each other is `client_isolation`, which the M4 does not return | 0x4009 (`guest.host_isolation`) | 0x4008 partial `guest.host_isolation` (m4-verified) | built; only while the Guest Network is off (on: never run). Turning it on asks a confirmation |
| IoT Network | On/off, SSID, password (security as read) | 0x4009 (`iot`) | 0x4008 whole `iot` object per band (m4-verified) | built: on (2.4 GHz only)/off, name and password while off. Refused: 5 GHz on, changes while on, WPA3, VLAN or another security (never run) |
| WPS | Push button, one Deco at a time | 0x4215 | 0x4216 WPS_SET `{wps_list:[{device_id, wps_state, …}]}` (guarded) | built but blocked; not verified on the M4 |
| Internet Connection → IPv4 | Ignore Ping from WAN; Internet Connection Type, IP Address, Subnet Mask, Default Gateway, Primary/Secondary DNS | 0x4004, 0x400C | 0x4005 (guarded, area `wan`, word `wan`, Keep/Revert) | built: Ignore Ping writable (m4-verified); the rest read-only here, edited under Internet Settings |
| Internet Connection → IPv6 (status) | WAN: connection type (PPPoE on the test unit), IPv6 address, primary/secondary DNS. LAN Info: address prefix, link-local IP | 0x4006, 0x400C | — | built (read verified on the M4) |
| IPv6 → Internet Settings | Connection type, Sync IPv4 Account (or username/password), Get IPv6 Address (Stateful / Stateless / Non-Address / Auto), Prefix Delegation, DNS Address, Assigned Type (ND proxy / SLAAC+Stateless DHCP / DHCPv6 / SLAAC+RDNSS) | 0x4006 | 0x4007 (guarded, typed word `ipv6`; **verified live on the M4**, jobs 5-13). Writable: PPPoE with Sync IPv4 Account, Auto address, Prefix Delegation on, DNS Auto, Assigned Type SLAAC or DHCPv6, and IPv6 on/off. Everything else is shown and refused ("Not supported yet") | built (writes need `DECO_WRITES=ipv6`) |
| IPv6 → Firewall Rules | IPv6 firewall rule list, Service Type presets, Internal IP from connected clients | 0x4230, 0x4234 | 0x4231 add, 0x4233 edit, 0x4232 remove (typed word `ipv6-firewall`; refused while IPv6 is off or has no prefix). **Verified live on the M4** 2026-12-24 (jobs 129-137): TCP, UDP and All, one rule at a time, and editing a rule in place, for a device on the Deco's own IPv6 network. The address is typed or picked with Select from Clients (a populated 0x4234 not yet seen through the panel). Beyond the app: HTTPS and SSH presets, device names in the rule list. | built, verified (add, edit, remove) |
| Internet Connection → Internet Settings | Internet Connection Type (Dynamic IP / Static IP / PPPoE / L2TP / PPTP as the M4 offers), its fields, PPPoE Username/Password | 0x4004 | 0x4005 (guarded, Keep/Revert) | built: PPPoE settings and Auto/Manual DNS writable (m4-verified); MTU, username/password, Service Name and connection type are view only for good. Leaving with unsaved edits asks first |
| Block List | Blocked clients, unblock | 0x4018 | 0x4019 (**m4-verified**, job 20) | done |
| Device Isolation | Isolated devices | 0x4302 | 0x4303 CLIENT_ISOLATION_SET `{enable}` (m4-verified, jobs 116/119); per-device via 0x4013 `enable_isolation` (m4-verified, jobs 117-118) | done (More → Device Isolation: switch and list with Remove). The switch turns on only with an empty list; devices are added from their client page while it is on |
| Network Optimization | Scan → per-band result → Optimize (channel change) | 0x424F | research. app 3.10.795: 0x424F NETWORK_OPTIMIZATION_SCAN → `{need_optimize, optimize_item, scan_time, optimize_time}`, v2 polls 0x4295, then 0x4250 NETWORK_OPTIMIZATION_OPTIMIZE (no body); channels before and after come from 0x4009 | built, scan and Optimize live-tested 2026-12-22 (no auto poll: `0x4295` absent) |
| Network Optimization → schedule | Auto-optimize every day / week | 0x426A | 0x4269 NETWORK_OPTIMIZATION_SCHEDULE_SET `{enable, mode, optimize_time, workday}` | not on M4 (0x426A status 12, 2026-12-22) |
| VPN | VPN server / client | 0x4360, 0x4370, 0x4372 | research. app 3.10.795: server 0x4361 `{type}`, 0x4362-0x4368 (servers, accounts), 0x4369/0x436A OpenVPN cert, 0x436B-0x436E WireGuard; client 0x4371, 0x4373-0x4375 | not built (left out on 22 Dec 2026): the reads answer on the M4, so it can be added later; the menu shows "coming" |
| VPN → NordVPN / Surfshark | Third-party sign-up | — | — | won't do (cloud; app 3.10.795) |
| Connection Notifications | — | — | — | won't do (cloud push) unless a local read exists. app 3.10.795: settings live in the cloud notification service; no TMP opcode |
| Managers | — | — | denied (MANAGER_PERMISSION_*) | won't do (account). app 3.10.795: adding a manager is a cloud account lookup |
| LED Control | Always On / Always Off / Scheduled Off | 0x401A | 0x401B (**m4-verified**, LED canary 2026-12-08) | write verified; screen built (only the Always On / Scheduled Off switch is sendable) |
| System | Node card (model, MAC, firmware), Show All Devices | 0x400F | — | built: node rows open node detail; Reboot Network and Reboot Schedule |
| System → Update Deco | — | — | denied | won't do (brick risk) |
| System → Reboot Deco | Reboot one node | — | 0x4016 (guarded) | built for a satellite (m4-verified 2026-12-22; area `reboot`, word `reboot`); main Deco not available yet |
| System → Reboot Schedule | Day/time | 0x42E0 | 0x42E1 (guarded). app 3.10.795: `{enable, setting:{mode, day, time}}` | built read-only: only re-sending the switched-off schedule is proven (2026-12-22); a changed or enabled schedule has not been sent |
| System → Backup | — | — | denied (cloud backup) | won't do (cloud). app 3.10.795: the file moves over TMP 0x43EA-0x43ED `{config_file, pin}`, but restore is denied and the list lives in the cloud |
| System → Network Nickname | Rename network | — | — (app 3.10.795: NBU cloud get/set, no TMP opcode) | won't do (cloud; app 3.10.795) |

## More → Advanced (in app order)

| Screen | Setting / content | Read (M4) | Write | Status |
|---|---|---|---|---|
| Operation Mode | Wi-Fi Router / AP | 0x40A0 | denied | won't do: the write is denylisted (menu shows "not on this Deco") |
| WAN Port | Fixed WAN port | 0x4242 | 0x4243 (guarded) | view only for good |
| Static Routing | Routes | 0x4294 | 0x4299 ROUTE_STATIC_ADD, 0x4297 modify, 0x4296 remove (m4-verified 2026-12-21, jobs 72-76), 0x4298 system routes | built, writes on the M4 verified |
| IPTV/VLAN | Disabled | 0x4224, 0x4063 | 0x420E (guarded) | view only for good |
| MAC Clone | Disabled | 0x4061, 0x4226 | 0x4227 (guarded) | view only for good |
| DDNS | Disabled | 0x40D0 | 0x40D1 DDNS_SET (turn-off body `inferred`, never run) | built, read-only; turn-off `inferred` and refused (amendment 2026-12-21) |
| LAN IP | IP Address, Subnet Mask | 0x4211 | 0x4212 (guarded) | built; LAN_IP_SET `inferred` (job 81 write-back only); the panel refuses a real change |
| DHCP Server | Start/End IP, gateway (read-only), DNS 1/2 | 0x4213, 0x4092 | 0x4214, 0x4093 (guarded) | built; DHCP_SET m4-verified for DNS changes (jobs 77-80), pool change `inferred` and refused (Start/End IP read-only), Smart DHCP read-only |
| Address Reservation | List (name, IP, MAC), `+` add, edit, remove | 0x40C0 | 0x40C1-0x40C3 (**m4-verified**, jobs 14-16, throwaway MAC) | done (normal writes; IP must be in the pool and free; panel host, this device and Deco nodes refused) |
| Fast Roaming | Disabled | 0x4208 | 0x4209 (m4-verified) | built |
| Beamforming | Enabled | 0x421B | 0x421C (m4-verified) | built |
| NAT Forwarding → Port Forwarding | Rules | 0x40B0 | 0x40B1-0x40B3 (m4-verified 2026-12-21, jobs 69-71) | built, writes on the M4 verified |
| NAT Forwarding → SIP ALG | Enabled | 0x421D | 0x421E SIP_ALG_SET (m4-verified 2026-12-21, jobs 66-68) | built, writes on the M4 verified |
| NAT Forwarding → UPNP | Enabled | 0x424A | 0x424B UPNP_SET (m4-verified 2026-12-21, jobs 62-65; applies late) | built, writes on the M4 verified |

## Beyond the app (candidates)

Features the Deco app doesn't offer on the M4, or only through TP-Link's cloud, that the panel can do locally. Each still needs research and an M4 read before it's built, and every write goes through the gate.

| Feature | How (local only) | Read (M4) | Status |
|---|---|---|---|
| Local Monthly Report, without the cloud and with longer history | Poll traffic and client list into SQLite; daily charts, top devices, new devices | 0x4014, 0x4012 | parked |
| Client event timeline (joined, left, roamed node, node up/down) | `0x4015` pushes + polling into `events` | 0x4012, 0x400F | parked |
| New-device alerts in the panel (replaces cloud Connection Notifications) | Compare the client list with known MACs | 0x4012 | parked |
| Offline MAC vendor lookup (replaces cloud MAC Lookup) | Bundled IEEE OUI list (MA-L, MA-M, MA-S; `vp run vendor-list`), looked up on the server | — | built (2026-12-22): on Client detail and in client search; a randomised MAC reads "Private address" |
| DHCP client list with lease expiry | Lease read | 0x423D | built (2026-12-22), without expiry: the M4's lease read is `{mac, ip}` only (`docs/protocol/lan.md`, section 6), so none is shown. DHCP Server screen: name, IP, MAC, Reserved mark, link to the client |
| IPv6 addresses of each client | Client list read; not made while IPv6 is off (it makes the Deco ping its neighbours) | 0x4234 | built (2026-12-24): first address on the Clients list row, all of them on Client detail, and in client search. A populated list not yet seen on the M4 |
| Per-node signal / backhaul view | Signal level list | 0x4094 | built: Overview shows each Deco's backhaul (Ethernet or Wi-Fi band); the signal level is used by Network Diagnostics |
| Wi-Fi schedule (radio off at night) | Inside ECO Mode, like the app (the M4's app has no separate Wi-Fi Schedule row). Read-only: the panel sends no schedule write until a live run verifies it; turning it on also needs the Deco's clock (0x427C), which the M4 does not answer | 0x43C2, 0x43C3 | built, read-only (upstream-verified write-back only; job 43 ended failed) |
| Hidden Wi-Fi tuning (bandwidth enhance / switch) | Reads are there. "Bandwidth Enhancement" (gate `wireless_bandwidth_enhance`) writes 0x4252 `{enable_ht160}`; "Channel width" (gate `bandwidth_switch`) writes 0x42F1. The M4's app has no Bandwidth Enhancement row and hides Channel width | 0x4251, 0x42F0 | not built: the M4's app has no such row (`docs/protocol/wifi.md`) |
| Local settings snapshot export / diff (replaces cloud Backup) | Full read snapshot to JSON, diff two snapshots; restore only through the gate for allowed writes | all `m4-read` | `live:snapshot` export done (2026-12-08); nightly panel backups (database copy that starts with writes stopped + password-free JSON of the newest held reads, keep 14) done (2026-12-23); diff and restore parked |
| Change audit log with one-tap restore | Write gate audit rows | — | audit rows + `GET /api/audit` done; UI and Restore later |
| Panel-side schedules (e.g. guest Wi-Fi off at a time, block a device on a timer) | More → Schedules: the panel sends Guest Network on/off and block/unblock one client at set times (panel host time zone), already-`m4-verified` writes through the gate. LED on/off is left out: its `enable` key has not run on the M4 | — | built; the four run in live mode (tried attended and audited, 22 Dec 2026). Guest Network on only while it is WPA2 with Allow Local Access off |
| Bulk actions (block / rename / reserve several clients) | The single gated writes, one at a time, run by the panel server; stops at the first failure; at most 10 | — | built (2026-12-22): Clients → select; not yet run live |
| Search across settings and clients | Panel-side index | — | parked |
| Network Diagnostics: says whether a problem is this device / its Wi-Fi, a Deco or the mesh, the network configuration, the ONU / fibre, or the ISP | Panel-host ping, traceroute, DNS and path-MTU checks + Deco internet/WAN/backhaul reads, fixed decision table; the M4 has no diagnostic opcodes, so router evidence is `inet_error_msg`, `speed_diagnose` and INTERNET_GET status/error codes | 0x400C, 0x4004, 0x4006, 0x400F, 0x4094, 0x4012 | built (2026-12-21): Network Diagnostics screen + per-client Diagnosis on Client detail; live verdict check still open |
| Connection History (outages, latency, packet loss over time) | Probe loop into SQLite | 0x400C | built (2026-12-21): probe loop every minute into `diag_samples`, outages and no-data gaps, 6 h-30 day timeline |
| ONU status (PON status, LOS, optical power), opt-in, read-only | ONU management page, if reachable from the LAN | — | dropped: an ONU can't be read reliably from the LAN; code removed, no live read ever ran |
| Speed Test (Cloudflare, not TP-Link's cloud test) | Panel host measures latency, jitter, download, upload via speed.cloudflare.com; over 12 parallel connections for about 5 s each way; user-triggered, capped at 2 GB / 30 s per run, refused while a watched write runs | — | built (2026-12-21) |
| Faster, more dependable than the app (shows the last reading at once, the visible screen's reads first, cards fill in as they arrive, old data always labelled, survives lockouts, dropped links and the app taking the session) | Panel-side: read cache with stale-while-revalidate, a ranked session queue that drops abandoned reads, per-card endpoints, gzip and cached assets; no extra router reads | all screen reads | built (2026-12-23): budgets and before/after numbers in `docs/performance.md`, checked by `vp run perf:check`; router reads with Overview open 612 → 492 an hour; tested on a phone |
| Opcodes that need a request body (37 answered `error_code 1`) | Research each; new settings become rows here. app 3.10.795 has bodies for 0x402D/0x402F/0x4031 `{owner_id}`, 0x403A, 0x4201/0x4202 `{version}`, 0x4265 `{scan_type}`, 0x4361 `{type}` (`docs/app-features.md`) | — | researched (2026-12-22, `docs/protocol/unexplained-opcodes.md`): what each one is and why it adds no row beyond those above |

Still **won't do**, even as extras: firmware update, factory reset, operation mode, account/owner/manager changes, onboarding, and anything that makes the Deco call TP-Link's cloud (`docs/safety.md`).

### Won't do (from app 3.10.795)

| Feature | Why |
|---|---|
| Set Main Deco / Set as Main (0x420F) | Safety: moves the gateway role; denied |
| Remove Deco (0x4217), signal-source change (0x4091), Change Owner, Delete Network | Safety: denied (mesh/account) |
| Security database update (0x4237), firmware update and auto-update window (0x427F) | Safety: denied / guarded firmware area |
| Wi-Fi Coverage Heatmap | Cloud: gated by a cloud flag, floor plans stored in the cloud |
| Public IP Lookup, MAC Lookup | Cloud (no local implementation found in the app); offline OUI lookup is in Beyond the app |
| NordVPN / Surfshark, Connection Notifications, Network Nickname, manager invites, cloud backup list | Cloud |

## Not seen yet

The hamburger side drawer on the tab roots. The IPv6 Firewall Rules list and add screens (entry point found: Internet Connection → IPv6 → Firewall Rules).
