# Network Diagnostics: offline causes, panel-host checks, the ONU, Cloudflare speed test

Scope: Deco M4R v2 (US), firmware `1.8.2 Build 20251027 Rel. 36869`, Router mode, PPPoE on the WAN, behind a bridging ONU.
Research date: 2026-12-21. No router, ONU, TP-Link cloud or Cloudflare endpoint was contacted for the research. The sources are:
- upstream code and docs, read at the commits listed under **Sources**;
- the M4 fixtures in `src/server/deco/fixtures/` and the read sweep in `docs/capabilities.md`;
- behaviour observed in the Deco app 3.10.795 (keys, types, values, conditions, user-facing strings);
- the panel's own code (`src/server/features/connectivity/`, `Dockerfile`, `compose.yaml`).

msageha/tplink-deco-be85-api (GPL-3.0) was read only for facts.

Headlines:
- **The M4 has no local Ping, Traceroute or System Log opcode.** Neither the app's opcode table (`src/server/deco/opcodes.json`) nor the
  BE85 TMP route catalog has a ping, traceroute or syslog route. The app's own "Network Diagnostics" Tools tile is dead in this build, and its AI
  assistant's "Network Diagnostics" is a TP-Link cloud feature. Every active probe (ping, traceroute, path MTU, DNS, speed) runs **on the panel host**.
- **The richest router-side signal is already m4-read:** each node's `inet_error_msg` in `DEVICE_LIST_GET` (0x400F) is the exact enum the app
  turns into its offline titles ("Cable Unplugged", "Disconnected from Internet", "Main Deco is offline", ...). It is joined by `INTERNET_GET`'s
  `link_status` / `dial_status` / `inet_status` / `error_code` and the PPPoE error codes (-2101..-2104). The decision table uses
  these directly, with the app's own wording.
- **`speed_diagnose`** (per node in DEVICE_LIST, and top-level in INTERNET_GET) is the app's "Abnormal WAN port speed" / "Ethernet Backhaul speed
  is low" flag. It is local and already in the fixtures (`false`).
- **Two unswept read-only candidates**: `0x4327 DEVICE_ETH_PORT_INFO_GET` (per-port status, speed, bit-error rate; needs a `device_list` body)
  and `0x4321 NEGOTIATION_SPEED_GET`. The test M4's DEVICE_LIST has no `eth_port_info_support` key, so 0x4327 is probably unsupported. Both are
  `app-derived` and need one read in a live sweep before use.
- **The ONU is very likely unreachable from the LAN** in this topology. The M4 runs PPPoE, so its default route is the PPPoE tunnel. Its system
  routes have no 192.168.100.0/24 entry, its static routes are LAN-only, and PPPoE has no secondary WAN IP on the M4. A login to 192.168.100.1
  from the LAN would therefore go **into the ISP's network**, credentials included. ONU status needs the panel host on the ONU's own segment,
  so **the panel does not read ONU status**.
- **ICMP in the Docker image works today only through setuid `ping`.** `tracepath` (the right unprivileged traceroute and PMTU tool) is not
  installed. Add `iputils-tracepath` to the image.
- **Cloudflare speed test**: plain HTTPS GETs and POSTs to `speed.cloudflare.com/__down` and `/__up` (MIT library, Cloudflare). It can run from
  Node with `fetch`. Never POST to `/__results`. A polite test caps one test at about 150 MB and 60 s.

## Opcodes

No new opcode is needed. The table lists the reads the feature uses, the candidates and the ones to avoid.

| Hex | Name (`src/server/deco/opcodes.json`) | Kind | TMP route (msageha catalog, fact) | Denylist / guarded | Grade |
|---|---|---|---|---|---|
| `0x400C` | `INTERNET_GET` | read | `network/internet/read` (:480) | neither | `m4-read` |
| `0x4004` | `IPV4_GET` | read | `network/wan_ipv4/read` (:502) | neither | `m4-read` |
| `0x4006` | `IPV6_GET` | read | `network/ipv6/read` (:482) | neither | `m4-read` |
| `0x400F` | `DEVICE_LIST_GET` | read | `device/device_list/read` (:306) | neither | `m4-read` |
| `0x4094` | `DEVICE_SIGNAL_LEVEL_LIST_GET` | read | `device/signal_level_list/get` (:325) | neither | `m4-read` (empty list: wired backhaul) |
| `0x4012` | `CLIENT_LIST_GET` | read | `client/client_list/read` (:265) | neither | `m4-read` |
| `0x4014` | `CLIENT_LIST_SPEED_GET` | read | `client/traffic_stat/list` (:269) | neither | `m4-read` |
| `0x422F` | `DEVICE_LIST_SPEED_GET` | read | `device/speedinfo/read` (:326) | neither | `m4-read` |
| `0x4242` | `FIXED_WAN_PORT_GET` | read | `device/fixed_wan_port/get` (:318) | neither | `m4-read` |
| `0x4211` | `LAN_IP_GET` | read | `network/lan_ip/read` (:484) | neither | `m4-read` |
| `0x4213` | `DHCP_GET` | read | `dhcp/dhcp_info/read` (:342) | neither | `m4-read` |
| `0x423D` | `CLIENT_LEASE_GET` | read | `client/lease/get` (:268) | neither | `m4-read` |
| `0x4298` | `ROUTE_SYSTEM_LIST_GET` | read | `network/routes_system/getlist` (:494) | neither | `m4-read` |
| `0x4327` | `DEVICE_ETH_PORT_INFO_GET` | read **with a body** | not in the BE85 catalog | neither | `app-derived`, not swept; likely unsupported (no `eth_port_info_support`) |
| `0x4321` | `NEGOTIATION_SPEED_GET` | read | not in the BE85 catalog | neither | `app-derived`, not swept |
| `0x4010` | `SPEEDTEST_INFO_GET` | read | `device/speedtest/read` (:328) | neither | `m4-read` (idle, -1 speeds). Not used: TP-Link's test needs the cloud |
| `0x4011` | `SPEEDTEST_START` | write | `device/speedtest/write` (:330) | keep out (needs TP-Link's cloud) | not used |
| `0x40A3` | `OFFLINE_DETECTION_INFO_GET` | read | `device/detect_mode/read` (:304) | neither | M4 **rejects** an empty body (`error_code 1`, capabilities.md sweep). Not a diagnostic: see below |
| `0x40A4` | `OFFLINE_DETECTION_INFO_SET` | write | `device/detect_mode/write` (:305) | not used | not used |
| `0x4098` | `CHECK_WIFI_STATUS_GET` | read | `wireless/wifi_status/read` (:685) | neither | absent on the M4 (status 12) |
| `0x4028` | `MESSAGE_LIST_GET` | read; may mark messages as read | `cloud/message/read` (:286) | avoid (cloud message store) | not swept, not used |
| `0x409A` | `ALERT_LIST_GET` | read | not in the BE85 catalog | neither | not swept; optional later |
| `0x4207` | `EPONYMOUS_NETWORK_DETECTION` | **write** | `quick_setup/eponymous_detect/write` (:512) | avoid (onboarding family) | not used |
| `0x422E` | `FEEDBACK_LOG_BUILD` | write | `log_export/feedback_log/build` (:473) | **denylist** | never |
| `0x428F` | `CLOUD_SERVICE_STATE_CHECK` | read | in the catalog's blocked set (:566) | **denylist** | never |

Grades come from `src/server/deco/registry.ts:102-146` and the capabilities.md read sweep of 2026-12-08. `0x4327`, `0x4321`, `0x4028`,
`0x409A`, `0x400D` and `0x4288` were not part of that sweep.

## 1. Router-side diagnostic fields (existing m4-read reads)

### 1.1 INTERNET_GET (0x400C): WAN link and PPPoE session

The fixture `src/server/deco/fixtures/0x400c_INTERNET_GET.json` (abridged, values redacted):

```json
{
  "link_status": "plugged",
  "speed_diagnose": false,
  "ipv4": {
    "connect_type": "pppoe", "auto_detect_type": "pppoe",
    "dial_status": "connected", "inet_status": "online", "error_code": 0,
    "enable_auto_dns": true,
    "ip_info": { "ip": "…", "mask": "255.255.255.255", "gateway": "<PPPoE peer>", "dns1": "…", "dns2": "…", "mac": "…" }
  },
  "ipv6": { "connect_type": "unknown", "dial_status": "unknown", "inet_status": "offline", "error_code": 1, "ip_info": { "ip": "" } }
}
```

Field types and enum wire strings (app behaviour):

| Field | Type | Values | Meaning for the decision table |
|---|---|---|---|
| `link_status` | string | `plugged` / `unplugged` / `unknown` | Deco WAN port carrier. `unplugged` = cable or ONU LAN port down. **On the test M4 `plugged` proves nothing** (1.9). |
| `ipv4.dial_status` / `ipv6.dial_status` | string | `disconnected` / `connecting` / `connected` / `disconnecting` / `unknown` | PPPoE session state. |
| `ipv4.inet_status` / `ipv6.inet_status` | string | `online` / `offline` | The Deco's own reachability verdict. |
| `ipv4.error_code` / `ipv6.error_code` | `int` | see below | Last dial error. |
| `ipv4.ip_info.gateway` | string | PPPoE peer (BRAS) address | The ISP's first hop. |
| `ipv4.ip_info.dns1/dns2` | string | ISP DNS (with `enable_auto_dns: true`) | The ISP's DNS servers. |
| `speed_diagnose` | bool | | WAN port negotiated below expectations (see 1.4). |

`ipv6.error_code: 1` with `dial_status: "unknown"` is simply "IPv6 off" on the test M4 (fixture); treat it as "not configured", not as a failure.

**PPPoE error codes and the app's wording**:

| IPv4 code | IPv6 code | App message |
|---|---|---|
| `-2101` | `-2002` | "Invalid Username or Password." |
| `-2102` | `-2003` | "Unable to connect. Try again later or contact your ISP." |
| `-2103` | `-2004` | "PPPoE connection timed out. Try again later." |
| `-2104` | `-2005` | "Something went wrong with your PPPoE connection. Try again later." |
| | `-2001` | "Please fill in your IPv4 information first." |
| other non-zero | | "Something went wrong. Try again later." |

The app polls INTERNET_GET until `dial_status` is `connected`
or `disconnected`, then wait 5 s. A transient `connecting` should therefore not be a verdict: re-read before calling the PPPoE layer failed.

Confidence: field names and types `app-derived` + `m4-read` (fixture). Error-code meanings `app-derived`; only `0` observed on the M4.

### 1.2 IPV4_GET (0x4004) and LAN_IP_GET (0x4211)

- IPV4_GET `wan.mtu_size: 1480`, `support_mtu_size: true`, `dial_type: "pppoe"`, plus the same `ip_info` gateway and DNS
  (`fixtures/0x4004_IPV4_GET.json`). 1480 is the expected path MTU for the PMTU check (1452-byte ICMP payload + 28 header bytes).
- LAN_IP_GET `dns_server_ip` (the DNS servers the Deco is using, ISP ones here) and `wan_ip` (`fixtures/0x4211_LAN_IP_GET.json`).
- IPV4_GET `lan` gives the Deco's LAN IP (192.168.68.1/24): the panel's "Deco LAN" ping target.

### 1.3 DEVICE_LIST_GET (0x400F): per-node health and offline cause

Per-node keys in the fixture (`fixtures/0x400f_DEVICE_LIST_GET.json`, two M4R nodes):

| Key | Master | Satellite | Notes |
|---|---|---|---|
| `inet_status` | `"online"` | `"online"` | |
| `inet_error_msg` | `"well"` | `"well"` | **the app's offline-cause enum** (below) |
| `group_status` | `"connected"` | `"connected"` | mesh membership |
| `speed_diagnose` | `false` | (absent) | see 1.4 |
| `connection_type` | `[]` | `["wired"]` | backhaul type; `band2_4`/`band5` when wireless |
| `signal_level` | `{band2_4:"0", band5:"0"}` | `{"3","3"}` | strings, 0..3 |
| `eth_port_info_support` | absent | absent | gates 0x4327 (default false) |

**`inet_error_msg` enum**. The app reads it from the node's
DEVICE_LIST entry; null counts as `unknown`.

| Wire string | Meaning (from the app's handling) |
|---|---|
| `well` | healthy |
| `unplugged` | WAN cable unplugged |
| `pppoe` | PPPoE problem |
| `isp` | ISP problem |
| `master_unplugged`, `master_unknown` | the main Deco's problem, seen from a satellite |
| `strong`, `weak`, `low_connection` | backhaul quality (`weak`/`low_connection` = "Unstable Connection") |
| `unknown`, `unknown_slave`, `missing` | unknown |
| `isolated`, `disconnected`, `disconnected_master` | node cut off from the mesh / main Deco offline |
| `plc`, `plc_backhaul_disconnected` | powerline models only |
| `with_ip_static_ip`, `with_ip_dynamic_ip`, `with_ip_pppoe` | WAN IP obtained, no internet |
| `without_ip_dynamic_ip`, `without_ip_pppoe`, `without_ip_pppoe_not_respond` | no WAN IP (PPPoE: no answer from the server) |
| `once_online` | was online, then dropped ("My internet suddenly stops working") |
| `l2tp_*`, `pptp_*`, `with_ip_l2tp`, `with_ip_pptp` | L2TP/PPTP variants (values 22-35) |
| `dsl_training`, `dsl_trained_error`, `dsl_trained_mismatch`, `pppoa*`, `ipoa*` | DSL models |
| `sim_*`, `cpe_*`, LTE/5G/RE backup (`5g_backup_online`, ...) | cellular / backup models |
| `fixed_wan_port_unplugged` | the fixed WAN port has no cable |
| `loop`, `loop_lan` | network loop detected |
| `hb46pp_*` | Japan-specific IPv4-over-IPv6 |

The app treats `weak` or `low_connection` as a weak network, and `loop` or `loop_lan` as a loop warning.

**How the app words each cause**.
Default title "Unable to connect to the internet", tips header "Please do the following:". Router-mode variants listed (AP and DSL differ).

| `inet_error_msg` | Title | Tips (app wording, abridged) |
|---|---|---|
| `well` | "Deco Health Check" | "Deco is working well." |
| `unplugged` | "Cable Unplugged" | "Check if the main Deco is connected to your modem or an Ethernet outlet." / "Connect a PC to your modem to verify if the modem and the Ethernet cable work properly." / "Make sure the cable is securely connected, then reboot the main Deco." (+ a WAN-negotiation tip when the `speed_negotiation` component exists) |
| `without_ip_pppoe`, `without_ip_pppoe_not_respond` | default | "Check if your internet connection type (PPPoE) is correct. If you are unsure, contact your ISP." / "Contact your ISP to make sure the internet service is working normally." |
| `with_ip_pppoe`, PPPoA | default | "Contact your ISP to make sure the internet service is working normally." |
| `with_ip_dynamic_ip` | "WAN IP address obtained but no internet access" | modem / ISP checks |
| `without_ip_dynamic_ip` | "No internet access and no WAN IP obtained" | |
| `once_online` | "Disconnected from Internet" | "Connect a PC to your modem to verify if the modem has internet access." / "If the PC can access the internet but the main Deco cannot, reboot the modem and the main Deco." / "If the PC cannot access the internet as well, please contact your ISP and describe the issue as "My internet suddenly stops working."" |
| `disconnected_master` | "Main Deco is offline" | power-on / replug tips |
| `disconnected`, `plc` | "We couldn't find the Deco" | "Make sure this Deco is powered on." / "Move this Deco closer to a Deco that you've already set up, then check internet status in dashboard." |
| `weak`, `low_connection` | "Unstable Connection" | "This Deco's connection is unstable. Please check the Help Guide to optimize." |
| `fixed_wan_port_unplugged` | "Ethernet cable is not connected properly." | "Please connect the Ethernet cable to the WAN port (%s)." |
| `loop`, `loop_lan` | "Network loop detected" | |
| `missing`, `unknown_slave`, default | "Unknown error" | |

When custom (secure) DNS is set, the app adds "Make sure the DNS Servers you have set are available." When a Wi-Fi Schedule is active, a
schedule-specific page is shown instead.

Confidence: enum and mapping `app-derived`. Only `well` has been seen on the test M4 (and in Atlantis's M5 testdata,
`up:t0mer_Atlantis/internal/deco/tmpclient/parse.go:90`, Apache-2.0, which parses `inet_error_msg` too: `upstream-verified` that the key exists).

### 1.4 `speed_diagnose`: low WAN or backhaul link speed

When a node's `speed_diagnose` is true, the node page shows a warning. The wording:
- main Deco: "Abnormal WAN port speed. Please check your WAN port connection." / "Check your WAN port connection", with tips about a Cat5e or
  better cable, a loose plug, and a modem port that is not Gigabit;
- satellite: "The Ethernet Backhaul speed is low..." / "Check your Ethernet Backhaul cable connection".

It is computed by the Deco and read locally (no cloud call). The fixture has `false`. `app-derived` + `m4-read` (key present).

### 1.5 FIXED_WAN_PORT_GET (0x4242): which port is WAN and its speed

`{fixed_wan_port:-1, type:"auto", linked_port:1, port_list:[{port:0, is_iptv:false, ethernet_physical_speed:1000}, {port:1, …, 1000}]}`
(`fixtures/0x4242_FIXED_WAN_PORT_GET.json`). `linked_port` is the port auto-detected as WAN; its `ethernet_physical_speed` (Mb/s) is the WAN
link rate. A value below 1000 on a gigabit line is the same evidence as `speed_diagnose`. `m4-read`.

### 1.6 Clients and backhaul: signal levels

`CLIENT_LIST_GET` online wireless clients carry `linked_device_info{device_id, connection_type:["band5"], signal_level{band5:N, band2_4:0},
signal_strength{band5:<dBm>}}`. Fixture pairs (level / dBm): 3 / -39, 2 / -67, 2 / -69, 1 / -87.

**The app has no dBm thresholds of its own.** It shows the level the Deco assigns:
- client page: 3 = "Strong", 2 = "Medium", anything else =
  "Weak". The row is shown only when the level is above 0; tapping toggles to the dBm value; accessibility text "Signal strength %d of 3 bars".
- node list: the same mapping over the best band; wired (and PLC) backhaul shows "Strong".

`DEVICE_SIGNAL_LEVEL_LIST_GET` (0x4094) returns `{device_list:[{device_id, signal_level:int, signal_strength:int}]}` for wireless-backhaul
satellites only. Ours is `{"device_list":[]}` because the satellite is wired (DEVICE_LIST `connection_type: ["wired"]`).

Decision-table thresholds: use the Deco's level (1 = weak) as the verdict, and show dBm as evidence. The fixture's level-1 client sits at -87 dBm,
the level-2 ones at -67/-69, consistent with the common -70 / -80 dBm breaks, but those numbers are `inferred`, not the app's.

### 1.7 Things that look like diagnostics but are not

- **Offline Detection (0x40A3 / 0x40A4)** is the Internet Backup failover setting `{detect_mode:"single"|"dual", dns, ping:{ipv4, ipv6}}`
  (component `offline_detection`). The M4 rejects the read (`error_code 1`). Not used.
- **The app's "Network Diagnostics" tile** does nothing. The AI assistant's "Network Diagnostics" is a TP-Link cloud chat. "Wi-Fi diagnosis"
  is a phone-side scan. None is a router opcode.
- **System log**: on BE65, roquerodrigo (MIT, `up:roquerodrigo_tplink-deco-api/docs/endpoints/logs-and-diagnostics.md`) reads it over the
  **luci web API** (`/admin/log_export` `feedback_log`: `build {level}` then `read {index, limit}` → `{logList[{time, level, type, content}],
  totalNum, currentIndex}`), and `/admin/auto_test` (nat/upnp/dhcp/wifi/all_info). `build` is a write; `all_info` returns Wi-Fi and default
  passwords. The M4's luci API is untested (capabilities.md:23) and the TMP twin `FEEDBACK_LOG_BUILD` is denylisted. Out of scope.

### 1.8 Candidate reads to sweep once

**0x4327 `DEVICE_ETH_PORT_INFO_GET`**:
- request body `{"device_list":[{"device_id":"<node id>"}]}` (a read with a body);
- result `{"device_list":[{"device_id":…, "port_info":[{"port":int, "port_speed":int, "bit_error_rate":float,
  "ports_status_info":[{"status":str, "type":str}]}]}]}`;
- `status`: `well` / `unplugged` / `dial_failed` / `no_internet`; `type`: `wan` / `lan` / `iptv` / `voip` / `eth_bkhl`;
- gated per node by DEVICE_LIST `eth_port_info_support` (default false) and component `device_eth_port` v1.
  It is switched off in this app build, so the app never sends it.
- The test M4 has no `eth_port_info_support`, so expect status 12 or an error. Grade `app-derived`. If it answers, it is the best "which cable" signal.

**0x4321 `NEGOTIATION_SPEED_GET`**: component `speed_negotiation`. The app shows no row for it on the M4. Body unknown
beyond empty. `app-derived`, unswept.

Both are reads, so no gate job; a body-carrying read still goes through `transport.request()` with a named registry row.

### 1.9 Measured on the test M4: WAN cable pulled (22 Dec 2026)

Read-only `live:diagnostics`, firmware `1.8.2 Build 20251027`, times UTC. The cable into the main Deco's WAN port was pulled at about
16:14:50 and put back at about 16:18:05.

- `link_status` read `plugged` the whole time, also in a fresh read at 16:16:46 with the cable out. `unplugged` was never seen there.
- That read: `ipv4.inet_status: offline`, `dial_status: connecting`, `error_code: -2103`, no WAN IP, gateway or DNS; both nodes
  `inet_status: offline`, `inet_error_msg: without_ip_pppoe_not_respond`, `group_status: connected`.
- The satellite's `connection_type` went from `["wired"]` to `["band2_4"]` (signal level 1) in that read, and was `wired` again after.
- The panel host's ping to the Deco lost 100% at about 16:14:58 and 16:15:02. By 16:16:09 it answered again at about 20 ms (0.35 ms
  before). `inferred`, not proven: the M4 re-detects which port is WAN, takes the LAN/backhaul port down for a moment and moves the
  satellite to Wi-Fi.
- After the cable was back, the read lagged: at 16:18:12 INTERNET_GET timed out while pings already answered. Healthy again by 16:19:31.

Second pull the same evening (out 16:32:33, back 16:36:10), with the panel's new rules:

- 16:32:53: INTERNET_GET timed out and pings to the Deco were lost: "The Deco can't be reached from this computer".
- 16:33:42: DEVICE_LIST_GET read `inet_error_msg: unplugged` on both nodes, in one sample only; INTERNET_GET timed out again.
- 16:34:18: `connecting`, `error_code: 1`, `with_ip_pppoe`, no WAN IP: "No internet session", the cable first in the advice.
- 16:35:49: `-2103`, `without_ip_pppoe_not_respond`. `link_status` read `plugged` in every answer.
- 16:36:47: healthy. Connection History: one outage, "No internet session", 16:33:42 to 16:36:47.

What the panel does with this: a diagnostics run reads the Deco again (INTERNET_GET first; if it gets no answer, nothing else is asked)
and never judges a read from before the run, only shows it with its age. No reply from the PPPoE server with no WAN IP names three
causes (cable, ONU or fibre, ISP). Connection History takes a Deco status no older than one round, and names an outage after its most
telling sample.

## 2. ICMP, traceroute and path MTU from the panel host

### 2.1 Current state

- `src/server/features/connectivity/probe.ts` runs the system `ping` with `execFile` (`-c 1 -W <s> <host>`), IPv4 literals only, and maps
  ENOENT / EPERM / EACCES / "operation not permitted" to `unavailable`. DNS uses `node:dns` `Resolver.resolve4`.
- `Dockerfile`: runtime `node:22-bookworm-slim`, `USER node`, installs `iputils-ping` only. `compose.yaml`: `network_mode: host`, with a comment
  suggesting `cap_add: [NET_RAW]` if a host drops it.

### 2.2 How ping gets its privilege in the image

- Debian bookworm ships iputils `3:20221126-1+deb12u1`. Its `iputils-ping.postinst` tries `setcap cap_net_raw+p` and falls back to
  **setuid root** when `setcap` is missing. The slim image has no `libcap2-bin`, so `/bin/ping` is setuid root
  (sources.debian.org, iputils 3:20221126-1+deb12u1, `debian/iputils-ping.postinst`).
- A setuid ping works for `USER node` as long as the container keeps `CAP_NET_RAW` in its bounding set (Docker's default) and
  `no-new-privileges` is not set. Some container hosts may differ: an open question.
- Without either, iputils falls back to **ICMP datagram sockets** (`SOCK_DGRAM, IPPROTO_ICMP`), allowed only when the process gid is inside
  `net.ipv4.ping_group_range`. That sysctl is per network namespace; with `network_mode: host` it is the host's value. On a recent
  desktop Linux it was `0 2147483647`, and `/usr/bin/ping` also had `cap_net_raw=ep`.
- Debian trixie (iputils `3:20240905`) had a reported regression where the capability was dropped (Launchpad #2089938). Pin bookworm or test after
  a base bump.

### 2.3 Traceroute and PMTU

- **`tracepath`** (Debian package `iputils-tracepath`) uses UDP with `IP_RECVERR`, needs **no privilege**, prints each hop and the discovered
  `pmtu`. It is the right tool. It is **not** in the image.
- `traceroute` (Butskoy) in default UDP mode is also unprivileged, but `-I` (ICMP) and `-T` (TCP) need `CAP_NET_RAW`. `mtr` needs raw sockets or
  a setuid helper. Neither adds anything over tracepath here.
- PMTU check: `ping -M do -s 1452 -c 1 <target>` must pass and `-s 1453` must fail with "message too long" / "Frag needed" when the path MTU is
  the M4's 1480. `-M do` works with both raw and datagram ICMP sockets.
- IPv6: `ping -6`, `tracepath -6`. Validate literals with `net.isIP()` before passing them; never pass a hostname the user typed without
  validation (no shell is involved with `execFile`, but options like `-f` must not be injectable: reject anything starting with `-`).
- Run every tool with `LC_ALL=C` so the output is parseable, and parse only `rtt`/`time=`/hop lines.
- Fallback when ICMP is unavailable: a TCP connect time to port 53 or 443 as a privilege-free latency stand-in, as PedroGrilo's dashboard does
  (`up:PedroGrilo_tplink-deco-dashboard/server/tracker.ts:6`, MIT). Label it "TCP connect", not "ping".

Confidence: `inferred` from package sources and a desktop Linux; the container behaviour needs one run.

## 3. The ONU (status not read)

The panel never contacts the ONU. No live read ever ran.

- Unreachable from the LAN (`inferred`, high confidence): the M4 runs PPPoE, its system routes have no 192.168.100.0/24, static routes are
  LAN-only and PPPoE has no secondary WAN IP. A request to 192.168.100.1 would go into the ISP's network.
- It could only be read with a second host interface on the ONU segment, or a direct cable.

## 4. Cloudflare speed test

Library: `@cloudflare/speedtest` (MIT, © 2023 Cloudflare; `up:cloudflare_speedtest`, commit 564a2c1). It targets browsers: timing uses
`PerformanceResourceTiming`, packet loss needs your own TURN server. The panel can port its method (with credit) to Node `fetch` rather than
run the library.

Endpoints (`src/config/defaultConfig.ts:206-275`):
- download: `GET https://speed.cloudflare.com/__down?bytes=<n>` (+ `measId`, `during` query params);
- upload: `POST https://speed.cloudflare.com/__up` with an n-byte body;
- results logging: `https://speed.cloudflare.com/__results`; the config lets it be `null`. **The panel never calls it.**
- A `cf-meta-*` response header set (colo, ASN, client IP) is reported by third parties, along with an undocumented `/meta` endpoint. They
  are not in the library: optional, unverified.

Method:
- latency = time to first byte of `__down?bytes=0`, median of the samples (`latencyPercentile` 0.5);
- bandwidth = bytes / transfer time, 90th percentile (`bandwidthPercentile` 0.9). The server's own processing time comes from the
  `server-timing` header (`cfReqDur;dur=` or the sum of `cfSpeed*`; `BandwidthEngine.ts:30-55`) and is subtracted for downloads. On `__up` the `cfSpeedWorker` time covers receiving the body (measured 2026-12-22: `cfSpeedWorker;dur=254` for a 280 ms 10 MB upload), so the panel does not subtract it for uploads;
- a size step ends a direction once a request lasts at least `bandwidthFinishRequestDuration` = 1000 ms; requests under 10 ms are ignored;
- loaded latency is sampled during transfers (`loadedRequestMinDuration` 250 ms, throttle 400 ms);
- on HTTP 429 the engine retries up to 3 times, waiting `retry-after` (default 5 s) (`BandwidthEngine.ts:7-25, 895-915`).

The library's default run (latency 20; down 100 kB ×10, 1 MB ×8, 10 MB ×6, 25 MB ×4, 100 MB ×3, 250 MB ×2; up 100 kB ×8, 1 MB ×6, 10 MB ×4,
25 MB ×4, 50 MB ×3) can move over 1 GB on a fast line.

**Measured on a gigabit line (2026-12-22):** one connection with a sequential step plan read well below the line rate (upload worst, about a
third); 6 connections came close; 12 or more reached it. Ramp-up took about 1-2 s. Downloads answered
HTTP 429 with `retry-after: 3600` after about 1.3 GB within a few minutes; uploads were not limited.

**The panel's method** (our choice; values in `limits.ts`):
- user-triggered only, never in the Connection History loop; one run at a time; at least 5 minutes between runs;
- first latency and jitter on the idle line (10 x `__down?bytes=0`, median, less `server-timing`), then download, then upload;
- each direction: 12 parallel HTTP/1.1 connections looping 25 MB requests for 5 s, bytes counted as they stream (partial requests
  count, so slow lines work); rate = bytes after a 2 s warm-up over the time after it, at least 1 s;
- upload bytes count once the socket takes them, and are bounded by the outgoing interface's `tx_bytes`, so send buffers cannot
  inflate the figure;
- hard caps: 2 GB per run, enforced while streaming; 30 s per run;
- on 429: stop that direction, no retry, keep the value only if the window is long enough, and refuse new runs until `retry-after`
  (stored with the run; 1 h when unnamed, at most 24 h). A 429 on the latency request skips the download; upload still runs;
- a rate above the outgoing interface's link speed (`/sys/class/net/<if>/speed`, skipped when unknown) is stored as failed;
- generic `User-Agent`, no cookies, no proxy, no `__results`, no account or token;
- the speed test measures the panel host's path. On a wired host it is a WAN number; label it "from the panel host";
- rows carry `method`: 1 = the earlier single-connection method (marked "old method" in the UI), 2 = this one.

## 5. Public targets

None of these may be a TP-Link host (no `tp-link.com`, `tplinkcloud.com`, `tplinkdns.com`, `tplinkrepeater.net`, etc.).

| Layer | Default target | Source of the address |
|---|---|---|
| Deco LAN | Deco LAN IP | IPV4_GET `lan.ip` (192.168.68.1) |
| ISP first hop | PPPoE peer | INTERNET_GET / IPV4_GET `ip_info.gateway` |
| ISP DNS | `dns1`, `dns2` | INTERNET_GET `ipv4.ip_info` (auto DNS) or LAN_IP_GET `dns_server_ip` |
| Beyond the ISP | `1.1.1.1`, `9.9.9.9` (IPv6 `2606:4700:4700::1111`, `2620:fe::fe`) | configurable |
| DNS via Deco vs direct | resolve a fixed name (e.g. `example.com`) at the Deco LAN IP, at the ISP DNS and at the public resolver | configurable name |

Finding the ISP's first hop beyond PPPoE: the PPPoE peer (BRAS) **is** the first hop and the Deco reports it. Many BRAS do not answer ICMP, which
is why `connectivity.ts` already treats a failed peer ping on PPPoE/L2TP/PPTP as a warning only (its `ceiling:` comment). For a hop that answers,
use `tracepath -n 1.1.1.1` and take hop 2 (hop 1 is the Deco); show it as evidence, never as a pass/fail on its own.

## 6. Decision table inputs (first failing layer wins)

| # | Layer | Inputs (all read-only) | Fail when | Evidence shown | Confidence |
|---|---|---|---|---|---|
| 1 | Panel host link | `os.networkInterfaces()`, default route | no non-internal IPv4 on the LAN subnet | interface, address | inferred |
| 2 | Deco LAN | ping Deco LAN IP; a read made during the run | no reply and no read answered | RTT, loss | m4-read (IP) |
| 3 | Mesh / node | DEVICE_LIST `group_status`, `inet_error_msg` in {`disconnected`, `disconnected_master`, `isolated`, `weak`, `low_connection`, `loop`, `loop_lan`}; 0x4094 levels; `connection_type` | any node not `connected`, or those values | node name, the app's title | app-derived |
| 4 | Deco WAN port | INTERNET_GET `link_status`; master `inet_error_msg` `unplugged` / `fixed_wan_port_unplugged`; FIXED_WAN_PORT_GET `ethernet_physical_speed`; `speed_diagnose` | `unplugged`; speed < 1000 or `speed_diagnose` = warning | port, speed | m4-read + app-derived |
| 5 | PPPoE session | `ipv4.dial_status`, `error_code`, `inet_error_msg` `without_ip_pppoe*` / `pppoe` | `dial_status` ≠ `connected` after a re-read; non-zero `error_code` | app message for the code | app-derived |
| 6 | ONU / PON | none: the ONU is not read (section 3); the verdicts name the ONU or fibre from Deco evidence | - | - | - |
| 7 | ISP gateway | ping PPPoE peer; `inet_error_msg` `with_ip_pppoe`, `isp`, `once_online` | `inet_status` offline with a session up | peer RTT (warning only if no ICMP) | m4-read + inferred |
| 8 | Beyond | ping 1.1.1.1 / 9.9.9.9; tracepath; PMTU 1452 | all public targets fail | hops, MTU | inferred |
| 9 | DNS | resolve via Deco, ISP DNS, public | Deco and ISP fail but public works = DNS; all fail = upstream | per-server result | inferred |
| 10 | IPv6 (only if IPV6_GET shows it enabled) | `ipv6.dial_status`, `inet_status`, `ping -6` | enabled and offline | address, code | m4-read |

Client layer (shown per device, outside the chain): CLIENT_LIST `signal_level` 1 = "Weak" (the app's word), 2 = "Medium", 3 = "Strong", with
the dBm; band; the node it is on (`linked_device_info.device_id`).

## Recommendations for the build

1. Tell the user to check the ONU's power and LOS lights when the Deco's evidence points past its WAN port.
2. Do not read the ONU (section 3).
3. Use `inet_error_msg` and the PPPoE `error_code` as the primary router verdicts, with the app's titles and tips; add `speed_diagnose` and
   `ethernet_physical_speed` to the WAN-port layer.
4. Add `iputils-tracepath` to the Dockerfile runtime stage. Keep bookworm; add a startup self-test that reports "ICMP: raw / datagram /
   unavailable" in the diagnostics screen.
5. Extend `probe.ts`: IPv6 literals (`ping -6`), PMTU (`-M do -s`), tracepath parsing, `LC_ALL=C`, reject arguments starting with `-`,
   TCP-connect fallback labelled as such. All timeouts in `limits.ts`.
6. Cloudflare: the method in section 4, with MIT credit in `docs/reuse.md` and `NOTICE` for what is ported; never `__results`.
7. Add registry rows for `0x4327` and `0x4321` as `inferred` reads only after a live sweep shows they answer; until then the feature must not
   depend on them.
8. Keep `0x4028 MESSAGE_LIST_GET`, `0x4207`, `0x4011`, `0x40A4` out of the feature. `0x422E` and `0x428F` stay denylisted.

## Open questions for a live read

1. (ONU reachability: moot, it is not read.)
2. Does the PPPoE peer answer ping? (Decides whether layer 7 can ever pass, or stays evidence-only.)
3. Do `0x4327` (with `{"device_list":[{"device_id":…}]}`) and `0x4321` (empty) answer, or return status 12 / `error_code`?
4. What is the M4's full COMP_NEGOTIATE component list (is `speed_negotiation`, `device_eth_port` present)? The fixture is incomplete.
5. Is the M4's luci web API present at all (capabilities.md:23 says "not tested")? Read-only check, no login.
6. On the container host: is `no-new-privileges` set, does the container keep `CAP_NET_RAW`, and what is `net.ipv4.ping_group_range`?
7. Is the real path MTU 1480 (`ping -M do -s 1452` passes, 1453 fails)?
8. During a controlled outage (e.g. ONU LAN cable pulled), which `inet_error_msg`, `link_status`, `dial_status` and `error_code`
   does the M4 report on each node? Record them as fixtures. **Answered for a pulled WAN cable in 1.9.**
9. (ONU pages: moot, it is not read.)

## Sources

- Fixtures: `src/server/deco/fixtures/0x400c_INTERNET_GET.json`, `0x4004_IPV4_GET.json`, `0x4006_IPV6_GET.json`, `0x400f_DEVICE_LIST_GET.json`,
  `0x4094_DEVICE_SIGNAL_LEVEL_LIST_GET.json`, `0x4012_CLIENT_LIST_GET.json`, `0x4242_FIXED_WAN_PORT_GET.json`, `0x4211_LAN_IP_GET.json`, `0x4213_DHCP_GET.json`,
  `0x423d_CLIENT_LEASE_GET.json`, `0x4298_ROUTE_SYSTEM_LIST_GET.json`, `0x4294_ROUTE_STATIC_LIST_GET.json`, `0x4010_SPEEDTEST_INFO_GET.json`, `0x4001_COMP_NEGOTIATE.json`.
- Read sweep and grades: `docs/capabilities.md` (sweep of 2026-12-08; line 23 for the web API); `src/server/deco/registry.ts:102-146`;
  denylist `docs/safety.md`, `src/server/deco/denylist.ts`.
- Panel code: `src/server/features/connectivity/probe.ts`, `connectivity.ts`; `src/server/limits.ts:130-133`; `Dockerfile`; `compose.yaml`.
- Behaviour observed in the Deco app 3.10.795.
- msageha/tplink-deco-be85-api (GPL-3.0, b07a588, facts only): `src/deco/catalog.py:265-269, 286, 304-342, 473-512, 566, 685`.
- roquerodrigo/tplink-deco-api (MIT, 6f6f356): `docs/endpoints/logs-and-diagnostics.md`.
- t0mer/Atlantis (Apache-2.0, 470b016): `internal/deco/tmpclient/parse.go:90`, `testdata/m5`.
- PedroGrilo/tplink-deco-dashboard (MIT, fe36e2b): `server/tracker.ts:6`.
- cloudflare/speedtest (MIT, 564a2c1): `src/config/defaultConfig.ts:206-275`, `src/engines/BandwidthEngine/BandwidthEngine.ts:7-55, 895-915`, README.
- Netgate: https://docs.netgate.com/pfsense/en/latest/interfaces/accessing-modem-from-inside-firewall.html ; OPNsense forum topic 50678;
  TP-Link community topics 842178, 812300, 710580 (snippets only).
- Debian iputils: https://sources.debian.org/src/iputils/3:20221126-1+deb12u1/debian/ ; Launchpad bug 2089938.
- Cloudflare metadata (unverified, third party): https://www.mintlify.com/hsblabs/universal-speedtest-cli/measurement/network-metadata ,
  https://publicapi.dev/cloudflare-trace-api .
