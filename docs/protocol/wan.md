# Internet Connection: IPv4 WAN, MAC Clone, WAN Port, IPTV/VLAN, remaining IPv6 (IPV4_SET, MAC_CLONE_SET, FIXED_WAN_PORT_SET, VLAN_SET / IPTV_SET, IPV6_SET, IPV6_FIREWALL_*)

Scope: Deco M4R v2 (US), firmware `1.8.2 Build 20251027 Rel. 36869`, test unit on WAN IPv4 = PPPoE, IPv6 on (pppoev6 + Sync IPv4 Account).
Research date: 2026-12-13/14. No router or cloud was contacted for this document. The sources are:
- upstream code and docs, read at the commits listed under **Sources**;
- our M4 fixtures;
- raw probe output from the M4 (git-ignored). Only shapes and character classes were read from it, never values;
- **the behaviour of the Deco Android app 3.10.795** (reference only: keys, types, values and conditions, never code).

msageha/tplink-deco-be85-api and AlexandrErohin/TP-Link-Archer-C6U are GPL. They were read only for facts (opcode → luci route names,
`dial_type` values in test data), and none of their code is quoted.

**Which app layer is the M4's.** The app has two WAN UI layers:
- The newer multi-WAN profile layer. It only caches values and sets "data changed" flags, and saves through a multi-WAN profile. **This is not the M4 path.**
- The legacy layer. **This is the M4 path.** Every body below comes from this layer.

**Headline:**
- **No upstream has run a single WAN write on hardware**: no IPV4_SET of any shape, no MAC_CLONE_SET, FIXED_WAN_PORT_SET, IPTV_SET or VLAN_SET.
  Every body below is `app-derived (3.10.795)` at best.
- **IPV4_SET `0x4005` is the opcode for every IPv4 Internet Connection setting**, including Ignore Ping from WAN (§1.1).
- **The app base64-encodes PPPoE credentials on write** (both fields). The M4 returns
  them in plain text on read, which the adapter tolerates. This contradicts deco-local ("plain") and confirms PedroGrilo (§1.5).
- **The app omits `user_info` when neither the username nor the password changed.** The panel's no-credentials PPPoE body is the app's own
  body, minus `service_info` when the PPPOE_SERVICE component is present (§1.5).
- **On our M4, `INTERNET_GET 0x400C` returns the PPPoE password in clear text** (`ipv4.user_info.password`; the fixture masks it). This is a
  secrets-handling risk for the snapshot table (§1.3).
- **Body sources now exist for MAC Clone (§2), WAN Port (§3), IPTV/VLAN (§4) and IPv6 firewall modify (§6).** They are still disruptive and
  have never run on any Deco.
- **Our `0x4001_COMP_NEGOTIATE.json` fixture is not the app's component list.** It was taken with an empty request body. The app sends
  `{role, username}`. The fixture lists only `firmware`, `11r` and `vlan` v1. Yet the app on the M4 shows L2TP/PPTP/DS-Lite/V6 Plus/OCN,
  IPv6 Prefix Delegation/Assigned Type and the **IPTV/VLAN** menu item, and each of those needs a component (or a component version) that the
  fixture lacks (§4.1, §5). Treat any gating decision based on that fixture as unproven.

## Opcodes

| Hex | Name (`src/server/deco/opcodes.json`) | Kind | Firmware route (msageha catalog, GPL, fact only) | Denylist / guarded | Grade on our M4 |
|---|---|---|---|---|---|
| `0x4004` | `IPV4_GET` | read | `network/wan_ipv4/read` | neither | `m4-read` |
| `0x4005` | `IPV4_SET` | write | `network/wan_ipv4/write` | **guarded** (`denylist.ts`) | none live; bodies `app-derived (3.10.795)` |
| `0x400C` | `INTERNET_GET` | read (status) | `network/internet/read` | neither | `m4-read` |
| `0x420C` | `WAN_SET` | write | (none recorded) | guarded (`denylist.ts`) | **not used** (no app sender found in the legacy layer) |
| `0x407B` / `0x407C` | `WAN_INFO_GET` / `WAN_INFO_SET` | read / write | (none recorded) | `0x407C` guarded | not swept on the M4; **not used** |
| `0x404E` / `0x404F` | `WAN_ISP_GET` / `WAN_ISP_SET` | read / write | `network/wan_isp/get` / `set` | `0x404F` guarded | GET **absent** (status 12); the app uses it only under a condition the M4 doesn't meet (§1.1); **not used** |
| `0x4226` (also `0x4061`) | `MAC_CLONE_GET` | read | `network/mac_clone/read` (`0x4061`) | neither | `m4-read`; `0x4061` returns the same `{enable:false}` |
| `0x4227` | `MAC_CLONE_SET` | write | `network/mac_clone/write` is `0x4062` | guarded (`denylist.ts`) | none live; body `app-derived (3.10.795)` |
| `0x4293` | `MAC_CLONE_CLIENT_LIST_GET` | read | `network/mac_clone_list/read` | neither | `m4-read` |
| `0x4242` | `FIXED_WAN_PORT_GET` | read | `device/fixed_wan_port/get` | neither | `m4-read` |
| `0x4243` | `FIXED_WAN_PORT_SET` | write | `device/fixed_wan_port/set` | guarded (`denylist.ts`) | none live; body `app-derived (3.10.795)` |
| `0x420D` (also `0x4063`) | `VLAN_GET` | read | `network/vlan/read` (`0x4063`) | neither | `m4-read`; `0x4063` returns the same object |
| `0x420E` | `VLAN_SET` | write | `network/vlan/write` is `0x4064` | guarded (`denylist.ts`) | none live; body `app-derived (3.10.795)`. **The M4 app's IPTV/VLAN screen sends this** (§4) |
| `0x4224` | `IPTV_GET` | read | `iptv/iptv/get` | neither | `m4-read` |
| `0x4225` | `IPTV_SET` | write | `iptv/iptv/set` | guarded (`denylist.ts`) | body `app-derived (3.10.795)`, but **not used on the M4**: its menu item ("IPTV") needs the `iptv` component, and the M4 app shows "IPTV/VLAN" instead (§4.1) |
| `0x4006` / `0x4007` | `IPV6_GET` / `IPV6_SET` | read / write | `network/ipv6/read` / `write` | `0x4007` guarded, **enabled** | `m4-verified` for the shapes in `ipv6.md`; the rest is `app-derived (3.10.795)` (§5) |
| `0x4230` | `IPV6_FIREWALL_LIST_GET` | read | `ipv6_firewall/firewall/read` | neither | `m4-read` |
| `0x4231` | `IPV6_FIREWALL_LIST_ADD` | write | `ipv6_firewall/firewall/write` | neither | `upstream-verified` (X60); app body agrees |
| `0x4232` | `IPV6_FIREWALL_LIST_REMOVE` | write | `ipv6_firewall/firewall/remove` | neither | `upstream-verified` shape, needs IPv6 on; app body agrees |
| `0x4233` | `IPV6_FIREWALL_LIST_MODIFY` | write | `ipv6_firewall/firewall/modify` | neither | **m4-verified** 2026-12-24 (job 136, §6) |

The route names are from msageha `src/deco/catalog.py` (GPL; facts about opcode → luci module/form/operation only).
The `pydeco/...` labels our sweep shows for `0x4226` and `0x420D` (`docs/capabilities.md` sweep table) come from our own probe list, not the
firmware. The raw sweep shows that `0x4061` and `0x4063` give exactly the same replies as `0x4226` and `0x420D`. The app sends only the table
opcodes (`0x4226/0x4227`, `0x420D/0x420E`), never `0x4062`/`0x4064`, and neither do we.

### Envelope (all writes in this document)

The app has **no `operation` key anywhere**. For flagged commands it wraps the body as `{config_version: <now ms>, params: <body>}` and
otherwise sends the body raw. **Null fields are omitted.** Every "set to null" below means "key absent".
PedroGrilo's `{config_version, params}` is the app's envelope.
The panel keeps `{"operation":"set","params":{…}}`. It is `m4-verified` on the sibling `network/ipv6/write` handler (IPV6_SET jobs 5-13) and
upstream-verified on the X60 (deco-local `WRITES.md`). The opcode chooses the handler, and our M4 has accepted `operation` there.

---

## 1. IPv4 Internet Settings and Ignore Ping from WAN

### 1.1 Which opcode: `IPV4_SET 0x4005`, and only it

| Candidate | Evidence | Decision |
|---|---|---|
| `IPV4_SET 0x4005` | **App behaviour:** the legacy WAN screens post `0x4005` for both the full save and the ping save, with body `{"wan": {...}}`. deco-local's trace (`WRITES.md`) and PedroGrilo's `setWan` agree | **Use for every IPv4 setting** |
| `WAN_ISP_SET 0x404F` | The app switches to it only when the WAN_ISP component is present AND (an ISP profile is set OR region DE). The ping save follows the same rule. `WAN_ISP_GET` is status 12 on our M4 | Not used |
| `WAN_SET 0x420C`, `WAN_INFO_SET 0x407C` | No sender in the legacy WAN screens | Not used. Stay guarded |

### 1.2 Read shape on our M4: `0x4004` IPV4_GET

`src/server/deco/fixtures/0x4004_IPV4_GET.json` (redacted):

```jsonc
{
  "wan": {
    "dial_type": "pppoe",          // string enum, see 1.4
    "enable_ping": true,           // bool. Ignore Ping from WAN, see 1.6
    "support_mtu_size": true,      // bool, capability flag (the app echoes it in every type write)
    "mtu_size": 1480,              // int
    "enable_auto_dns": true,       // bool
    "user_info": {"username": "…"},  // PPPoE only. PLAIN TEXT on the M4. No password key
    "service_info": {"enable": false},  // PPPoE service name block. No name keys here
    "ip_info": {"ip", "mask", "gateway", "dns1", "dns2", "mac"}  // live values; with auto DNS dns1/dns2 are the ISP's
  },
  "lan": {"ip_info": {"ip": "192.168.68.1", "mask": "255.255.255.0", "mac": "…"}}
}
```

- **Username encoding on the M4 read: plain text.** In the raw probe output its length is not a multiple of 4, so it is not base64. The app
  reads it anyway: it decodes only values that match its base64 pattern, and returns any other value raw.
- The keys match the app's legacy IPv4 WAN object:
  - `dial_type` (enum), `enable_ping` and `enable_auto_dns` (Boolean), `mtu_size` (Integer), `support_mtu_size` (Boolean)
  - `ip_info`, `user_info`, `service_info`
  - `aftr_name`, `aftr_type`, `dslite_type`, `carrier` (Integer), `auto_switch_dial`
  - `secondary_connection` (connection type), `session_up_time` (Long)
  - `connection_info`: write-only
  - `ip1_info` / `ip2_info`: read-only. L2TP/PPTP carry the secondary connection in `ip1_info`; it is not on our M4.
- The same keys appear on the X60 (deco-local `deco_features.py`) and the X55 (PedroGrilo `mapWan`).

### 1.3 `0x400C` INTERNET_GET `ipv4` (status, and the PPPoE secret)

The fixture `0x400c_INTERNET_GET.json` holds:
- `ipv4 {connect_type:"pppoe", dial_status:"connected", inet_status:"online", auto_detect_type:"pppoe", error_code:0, enable_auto_dns,
  ip_info{…}, user_info{username, password}, service_info{enable:true, service_name, server_name}}`
- `link_status:"plugged"`, `vlan:{support_tag_802_1q:false}` and `speed_diagnose:false`

Notes:
- **`ipv4.user_info.password` is the real PPPoE password in clear text**, not a mask. The fixture shows `<masked>` only because
  `scripts/fixtures/redact.ts` masks `pass` keys.
- `service_info.service_name` / `server_name` are **plain text** in the raw output (not base64). The fixture shows base64 placeholders
  because the redactor treats every `name` key as base64 text, so **the fixture misrepresents the encoding**. The app base64-encodes both
  names when it writes them.
- `service_info.enable` reads `true` here but `false` in IPV4_GET from the same run. Treat INTERNET_GET `service_info` as discovered session
  status, not a setting.

### 1.4 Connection types on the M4

Wire strings are as the app sends them.

| `dial_type` (wire) | App label | Offered on the M4? | Body in §1.5 |
|---|---|---|---|
| `dynamic_ip` | Dynamic IP | yes | dynamic_ip |
| `static_ip` | Static IP | yes | static_ip |
| `pppoe` | PPPoE | yes (the test M4) | pppoe |
| `l2tp`, `pptp` | L2TP, PPTP | yes (shown by the app on the M4; needs a component missing from our fixture) | l2tp / pptp |
| `dslite` | DS-Lite | yes | dslite; also the JP presets |
| `v6_plus`, `ocn` | V6 Plus, MAP-E(OCN) | yes; listed only while IPv6 is on and not bridge/6to4 | adds `carrier` 1/2 for MAP-E |
| `hb46pp`, `pppoa`, `ipoa`, `bridge`, `map_e_*` | n/a | not offered on the M4 |  |

The `ds_lite_transix/xpass/v6_connect/other` constants are UI-only. The app turns them into `dslite` plus `dslite_type`/`aftr_name`.

**The panel never writes a type change.** The L2TP/PPTP/DS-Lite/V6 Plus/OCN bodies below are for the record. These
types stay read-only **by design**, not for lack of a source.

### 1.5 Write body `0x4005`, per type

There is **no pre-save confirmation** in the app (only an unsaved-changes dialog).

The app builds a **fresh** body. It never echoes the read, so there is no `lan`, no `ip_info.mac`, no `enable_ping` and no live `ip_info.ip`
for non-static types. It sets `dial_type` and `support_mtu_size` = the read flag (always present on the M4), then the keys for that type.
`mtu_size` is parsed from the field as an integer, and an empty field gives null (key absent).

The bodies below show only `params`. The panel adds its `"operation":"set"` envelope.

```jsonc
// dynamic_ip
{"wan":{
  "dial_type":"dynamic_ip", "support_mtu_size":true,
  "enable_auto_dns":true,                       // Boolean
  "mtu_size":1500,                              // Integer
  "ip_info":{"dns1":"x.x.x.x","dns2":"x.x.x.x"} // ONLY when enable_auto_dns=false
}}

// static_ip   no enable_auto_dns
{"wan":{
  "dial_type":"static_ip", "support_mtu_size":true,
  "ip_info":{"ip":"…","mask":"…","gateway":"…","dns1":"…","dns2":"…"},
  "mtu_size":1500
}}

// pppoe
{"wan":{
  "dial_type":"pppoe", "support_mtu_size":true,
  "enable_auto_dns":true,
  "mtu_size":1480,
  "ip_info":{"dns1":"…","dns2":"…"},           // ONLY when enable_auto_dns=false
  "service_info":{"enable":bool,"server_name":"<b64>","service_name":"<b64>"},  // ONLY if the PPPOE_SERVICE component is present
  "user_info":{"username":"<b64>","password":"<b64>","auto_config":false}       // ONLY per the rule below
}}

// l2tp / pptp  — record only
{"wan":{
  "dial_type":"l2tp"|"pptp", "support_mtu_size":true, "mtu_size":int,
  "user_info":{"username":"<b64>"?, "password":"<b64>"?, "vpn_server":"<plain>"},   // no auto_config
  "secondary_connection":"dynamic_ip"|"static_ip",                                  // connection type
  "connection_info":{"ip","mask","gateway","dns1","dns2"}                           // ONLY when secondary is static_ip
}}

// dslite — record only
{"wan":{"dial_type":"dslite", "support_mtu_size":true, "aftr_type":"auto"|"manual", "aftr_name":"…", "dslite_type":"…"?}}
// v6_plus / ocn — record only: dial_type + carrier (Integer 1/2 for MAP-E presets)
```

Validation limits from deco-local `deco_features.py` (MIT): MTU 576-1500, 1492 for PPPoE, `dns2` may be `""`. The app's MTU presets
are 1500, 1492, 1480, 1460, 1420, 576 and the 8848 sentinel.

**PPPoE `user_info`: the rule.**
- If the read type is `pppoe` (same type):
  - `username` is set only if it differs from the read value;
  - `password` is set only if it differs from what the field held at load. With a username but no password in the read, the field shows a
    `********` placeholder, so an untouched password is never sent;
  - **if neither changed, `user_info` is null and omitted.**
- If the type changed to `pppoe`: both username and password are sent.
- Whenever `user_info` is present, `auto_config:false` is added.
- The app sends no `user_info` for a WAN_ISP ISP profile (not the M4).
- **Encoding: base64.** The app always base64-encodes `username` and `password` (an empty string stays `""`). `vpn_server` is plain.
  Quick setup encodes the same way.

**What this means for the M4:**
- The M4 returns credentials in plain text but the app writes base64. So the firmware probably decodes base64 on write and stores plain text.
  That is `inferred`: it was never sent. **The panel never sends credentials** (by design), so the encoding is recorded only.
- **Recommended first PPPoE body (no credentials): `{"wan":{"dial_type":"pppoe","support_mtu_size":true,"enable_auto_dns":true,"mtu_size":1480}}`.**
  The app sends exactly this when nothing but MTU/DNS changed, **plus** `service_info` if the PPPOE_SERVICE component is present. We can't
  tell from our fixture whether it is. Omitting `service_info` sends a subset of the app's body. Its effect is unknown, probably none, because
  the read has `service_info.enable:false`. The verify step catches a change (`dial_status`, username, password hash). Confidence:
  `app-derived (3.10.795)`.
- If a later change needs a value the app also writes (`service_info`), copy the app's rule: `{enable, server_name:b64, service_name:b64}`
  from the read, with empty names as `""`.

### 1.6 Ignore Ping from WAN: `enable_ping`

- Body: **partial** `{"wan":{"enable_ping":<bool>}}`. **Confirmed in the app:** it sends only `enable_ping` through IPV4_SET. Confidence
  `app-derived (3.10.795)`, and it agrees with deco-local (`WRITES.md`).
- **Polarity:** the M4's app shows **Ignore Ping from WAN** *on* while IPV4_GET reads `enable_ping: true`, so `true` means
  ignore pings. The panel's toggle mirrors the key directly. deco-local's "Answer pings from the internet" label is the opposite and is
  wrong for the M4.

### 1.7 Caveats (IPv4)

- **Every IPV4_SET except ping re-applies the WAN.** PPPoE re-dials and the public IP may change. PedroGrilo: "The Internet drops for a few
  seconds while the Deco reconnects. With wrong details it stays offline until you fix them" (its `en.ts`). deco-local calls it DISRUPTIVE
  (its `deco_api.py`). Whether the ping partial also re-dials is unknown (inferred: it probably reloads the firewall only).
- **IPv6 rides the PPPoE session** while `pppoev6` + Sync IPv4 Account is on (our M4). Any IPv4 PPPoE change also drops IPv6. Snapshot IPV6_GET.
- **IPv6 firewall rules may be flushed** when the IPv6 WAN/LAN protocol changes (roquerodrigo `ipv6-firewall.md`). Snapshot the list.
- **Control port:** the TMP port on 192.168.68.1 is LAN-side and has never closed on this M4 after a write (`capabilities.md`).
- Errors: `error_code 1` "invalid args" means a bad envelope or a wrong field type. No WAN-specific codes are documented. Any non-zero code
  means stop.
- A `dial_type` change away from `pppoe` loses the stored credentials. Restoring PPPoE needs them typed (the app sends both on a type change).
  The panel refuses type changes.

---

## 2. MAC Clone: `MAC_CLONE_SET 0x4227`

**Reads on our M4:**
- `0x4226` → `{"enable": false}` (fixture). `0x4061` gives the same.
- `0x4293` → `{client_list:[{mac, name (base64), client_type}]}` : the MACs the app offers under "connected device".

**App behaviour:** it writes `0x4227`, reads `0x4226` and takes the client list from `0x4293`.

**Keys:**
- `enable`: boolean, **always** sent;
- `mac`: string;
- `clone_mode`: wire values `custom` | `connected_device`. Omitted when not set.
**Bodies** :

```jsonc
{"enable":false}                                                          // off
{"enable":true,"clone_mode":"custom","mac":"AA-BB-CC-DD-EE-FF"}            // on, typed MAC
{"enable":true,"clone_mode":"connected_device","mac":"AA-BB-CC-DD-EE-FF"}  // on, MAC picked from 0x4293
```

- MAC format: upper-case hex with **hyphens**, the same as the `0x4293` list. The app's validator requires a unicast MAC that is
  not all-zero and not all-FF.
- The M4 app shows **MAC Clone (Disabled)** (`docs/app-ui-notes.md`).
- This settles the deco-local vs pydeco key conflict: both `enable` and `clone_mode` exist. pydeco's `{clone_mode}`-only body is incomplete.
- **Caveat:** changing the WAN MAC re-runs DHCP/PPPoE on the WAN ("bounces the internet connection", deco-local). An ISP
  that binds to the old MAC may refuse the new one until a lease timeout. The off write-back `{"enable":false}` is the app's own off body
  and the restore for any on-test.
- Confidence: `app-derived (3.10.795)`.

## 3. WAN Port: `FIXED_WAN_PORT_SET 0x4243`

**Read on our M4** (`0x4242_FIXED_WAN_PORT_GET.json`):
`{fixed_wan_port: -1, type: "auto", linked_port: 1, port_list: [{port:0, is_iptv:false, ethernet_physical_speed:1000}, {port:1, …}]}`.

**App behaviour:** it writes `0x4243`. Body keys: `fixed_wan_port` (integer), `linked_port` (integer), `port_list`, `type` (string
`"auto"` / `"fixed"`). The bodies it builds:

| Body | Used by |
|---|---|
| `{"type":"auto"}` | **WAN Port** screen, auto toggle on |
| `{"type":"fixed","fixed_wan_port":<int>}` | auto toggle off (the read's `linked_port`), and the port picker |
| `{"fixed_wan_port":<int>}` | older fixed-port screen (not the M4 menu) |

- Auto toggle off with `linked_port < 0`: the app opens a port picker instead of writing.
- Auto toggle on while Internet Backup is enabled: the app asks for confirmation first. Internet Backup is not on our M4.
- **On our M4** (`linked_port: 1`): "auto off" sends `{"type":"fixed","fixed_wan_port":1}`. That pins the port the modem is already on, and
  the restore is `{"type":"auto"}`.
- **Caveat:** choosing the wrong port makes the main Deco treat the modem's port as LAN. That means no internet, and possibly the Deco's DHCP
  server facing the modem. Recovery: move the modem cable to the pinned port, or use the Deco app. Pinning `linked_port` itself is the only
  safe fixed body.
- Confidence: `app-derived (3.10.795)`.

## 4. IPTV/VLAN: `VLAN_SET 0x420E` (M4) versus `IPTV_SET 0x4225`

**Reads on our M4:**

```jsonc
// 0x4224 IPTV_GET
{"enable": false, "type": "normal", "vlan_id": "0", "vlan_priority": "0",          // ids/priority are STRINGS in the read
 "iptv_port": {"port_mode": "WAN", "ports": [{"index":1,"port":-1},{"index":0,"port":-1},{"index":2,"port":-1}],
               "uplink_port": {"device_id": "…", "port": 0}}}
// 0x420D VLAN_GET (= 0x4063)
{"vlan": {"enable": false, "iptv_enable": false, "support_tag_802_1q": false,
          "iptv_port": { …same object as above… }}}
```

### 4.1 Which screen and opcode the M4 app uses (app behaviour)

| Item | Title | Shown when | Screen → opcode |
|---|---|---|---|
| `IPTV_VLAN` | **IPTV/VLAN** | `vlan` component **≥ v3** | IPTV/VLAN screen → `VLAN_SET` |
| `VLAN` | VLAN | `vlan` present and < v3 | VLAN screen → `VLAN_SET` |
| `IPTV` | IPTV | `iptv` component present | IPTV screen → `IPTV_SET` |

The M4 app shows **IPTV/VLAN** (`docs/app-ui-notes.md`). So the app negotiated `vlan` ≥ v3 (our fixture's "v1" comes from the empty-body
negotiation), and **the M4 app writes IPTV/VLAN with `VLAN_SET 0x420E`**. It shows no separate "IPTV" item, so `IPTV_SET` is not the M4 path.
**Never send both.**

### 4.2 `VLAN_SET` body (IPTV/VLAN screen)

The app posts `0x420E` with `{"vlan": {...}}`. The object is a **clone of the `0x420D` read**, then changed, so the write is a
**read-modify-write**. Keys:
- `enable`, `iptv_enable`, `tag_802_1q`, `iptv_tag_802_1q`, `enable_dhcp_option` (Boolean)
- `id`, `priority`, `iptv_id`, `iptv_priority`: **Integer**
- `isp_name`, `iptv_isp_name`: **base64**
- `iptv_mode`: `normal` | `bridge`
- `iptv_port`: the port object
- `iptv_wan`, `support_dial_types`, `support_tag_802_1q`, `support_iptv_802_1q`, `trained_xdsl_mode`, `type`, `vendor_ids`

What the app sets on the M4 path (vlan ≥ v3, not DSL, not WAN_ISP):
| Key | Value |
|---|---|
| `enable` | Internet VLAN toggle AND not (id = −1 and priority = −1) |
| `isp_name` | base64 of the ISP preset name, only when `enable`; Custom = `"Customized Internet VLAN ID"` |
| `id` / `priority` | int, or absent when −1. The app accepts ids 2-4094 |
| `iptv_mode` | `"normal"` (`"bridge"` only for the Bridge / PH-PLDT presets); absent when the master toggle is off |
| `tag_802_1q` | only if the router supports the 802.1Q tag, which it does **not on our M4** (`support_tag_802_1q:false`), so absent |
| `iptv_enable` | IPTV toggle (AND iptv id/prio set) |
| `iptv_isp_name` | base64 preset name, only when IPTV is enabled |
| `iptv_id` / `iptv_priority` | int or absent |
| `iptv_tag_802_1q` | only if vlan ≥ v4 and `support_iptv_802_1q` not false |
| `iptv_port` | the port object only with multi-port selection, else absent |

- **Off** (master toggle off): `{"vlan":{"enable":false,"iptv_enable":false,"support_tag_802_1q":false}}`.
  `iptv_port` is **dropped** (set to null). If vlan ≥ v4, `iptv_tag_802_1q` may be added. This is the app's own off body, so it is the
  restore body.
- **On, Custom:** read clone + `{enable:true, isp_name:b64("Customized Internet VLAN ID"), id:int, priority:int, iptv_mode:"normal",
  iptv_enable:bool, iptv_isp_name:b64(…)?, iptv_id:int?, iptv_priority:int?, iptv_port:{…}?}`.
- **ints, not strings.** The IPTV_GET read has string ids; the VLAN body writes Integer.
- `support_tag_802_1q:false` only hides the 802.1Q **tag** toggle. The VLAN **ID** is still settable. The earlier note "Internet VLAN not
  supported on the M4" was wrong.
- The app shows a redirect dialog before saving only when IPTV ≥ v2 is bridged and vlan < v3. That doesn't apply to the M4.

The `VLAN`-only screen (vlan < v3) sends the same object with every `iptv_*` key nulled, and `priority`/`tag_802_1q` only for
vlan ≥ v2 + Custom. That is PedroGrilo's `vlanParams` shape, and **not the M4 path**.

### 4.3 `IPTV_SET 0x4225` (record only; not the M4 path)

The app posts `0x4225` with
`{enable (boolean), type: "normal"|"bridge", mode: base64 preset name ("Custom", "Singapore-Singtel", …), vlan_id: Integer, vlan_priority: Integer}`.
Off is `{"enable":false,…}`. A confirm dialog appears for bridge when IPTV ≥ v2 and VLAN is enabled.
roquerodrigo's web-form example (`iptv.md`, int booleans) is the luci web API, not this body.

### 4.4 Caveats

- A wrong Internet VLAN ID cuts the internet: the WAN stops getting a DHCP lease or PPPoE session. IPTV port mapping moves a LAN port into
  the IPTV bridge, so a wired client on that port loses the LAN. Restore with the off body. Recovery: the Deco app.
- `iptv_port` is absent in the app's off body. After an off write, the read-back may lose the port map or keep it. The panel verifies
  `enable` and `iptv_enable` **and** that `iptv_port` is unchanged (it reads it before and after), and a loss fails the job and stops
  writes: the off body cannot put a dropped map back, so a silent loss is not acceptable (stricter than "record only"). The restore
  is the same off body, and only from a snapshot that was off: with Internet VLAN or IPTV on in the snapshot the write is refused until an
  on-read settles how `isp_name`/`iptv_isp_name` are encoded.

---

## 5. IPv6: the remaining options (extends `docs/protocol/ipv6.md`)

Already `m4-verified` (`ipv6.md` Confidence): off; pppoev6 + Sync IPv4 Account + Auto + PD on + auto DNS; the two-request order; Assigned
Type slaac ↔ dhcpv6. Everything below is `app-derived (3.10.795)` and has never run on any Deco, unless marked otherwise.

### 5.1 Exact wire strings

| Field | Values (exact) | App label |
|---|---|---|
| `wan.dial_type` | `dynamic_ipv6`, `pppoev6`, `6to4`, `bridge` (+ `6rd` behind a flag) | Dynamic IP, PPPoE, 6to4 Tunnel, Bridge |
| | **No static IPv6 type exists in the app.** "Static IPv6" is not a gap: the app doesn't offer it | n/a |
| `wan.get_addr_type` | `auto`, `stateful`, `stateless`, `non_address` | Auto, Stateful (DHCPv6), Stateless (SLAAC), Non-Address |
| `wan.enable_prefix_delegation` | Boolean | Prefix Delegation |
| `lan.assigned_type` | `dhcpv6`, `nd_proxy`, `rdnss`, `slaac` | DHCPv6, ND proxy, SLAAC+RDNSS, SLAAC+Stateless DHCP |

Keys: `wan` {`dial_type`, `get_addr_type`, `enable_prefix_delegation`, `ip_info`, `enable_auto_dns`, `enable_share_ipv4`,
`service_info`, `session_up_time`, `user_info` (base64, as for IPv4)}; `lan` {`assigned_type`, `ip`, `prefix`};
top level {`enable_ipv6` (boolean, always sent), `wan`, `lan`}.

### 5.2 The two-request rule (app behaviour)

- The app sends `0x4007` either with `{enable_ipv6, wan, lan}` or with `{enable_ipv6, wan}` only.
- Which it does:
  - **`enable_ipv6` false, or IPV6_GET's `wan_version` ≥ 1 → one request** (`{enable_ipv6, wan, lan}`).
  - **Otherwise → two requests, always:** `{enable_ipv6:true, wan}` then `{enable_ipv6:true, wan, lan}`.
- **Our M4 has no `wan_version`** (`ipv6.md`), so every enabled IPv6 save is two requests. That is `m4-verified` for pppoev6 (jobs 8-9).
- The multi-WAN layer's similar-looking values are only "data changed" flags, not this rule.
- The home-screen IPv6 toggle follows the same rule with no `lan`. Turning IPv6 on sends
  `{enable_ipv6:true, wan:{dial_type, get_addr_type, enable_auto_dns}}` twice (`lan` is omitted from the second). The wan
  values come from the current read, or `dynamic_ipv6`/`stateful`/`true` if there is none. The app then waits 5 s and re-reads.

### 5.3 Bodies per option

With the toggle off: `{"enable_ipv6":false}` (one request). With the toggle on, the app builds fresh `wan`, `lan` and `ip_info` objects.
**`lan` is attached whenever the `wan` component is ≥ v2 or the device is DSL.** The M4 app shows Prefix Delegation and Assigned Type
(`docs/app-ui-notes.md`), so this holds on the M4.

| Option | `wan` | `lan` | Requests on the M4 |
|---|---|---|---|
| Dynamic IP | `{dial_type:"dynamic_ipv6", get_addr_type, enable_auto_dns, enable_prefix_delegation}` (+ `ip_info:{dns1,dns2}` when manual) | `{assigned_type}` | 2 |
| PPPoE | `{dial_type:"pppoev6", get_addr_type, enable_auto_dns, enable_prefix_delegation, enable_share_ipv4, user_info?}` (+ dns) | `{assigned_type}` | 2 |
| 6to4 Tunnel | `{dial_type:"6to4", enable_auto_dns}` (+ dns); **no** `get_addr_type`, **no** PD | `{assigned_type}` | 2 |
| Bridge | `{dial_type:"bridge"}` | **`{}`** (an empty object) | **2** |
| 6rd (flagged, not on the M4 list) | `{dial_type:"6rd", ip_info:{auto_config, ipv4_mask_len, ip6rd_prefix_len, ip6rd_prefix, relay_ipv4_addr, dns}}` | as built | 2 |

**Sync IPv4 Account:**
- `enable_share_ipv4` = the toggle. **On:** no `user_info`.
- **Off:**
  - If the read type is already `pppoev6`, only a changed username/password is sent (else no `user_info`).
  - If the type changed, both are sent.
- Encoding: **base64**. **No `auto_config`**, unlike IPv4.
- The panel never sends credentials, so Sync off with its own account stays **read-only by design**.

`docs/capabilities.md` says `nd_proxy`/`rdnss` are refused, while the `ipv6.md` Confidence row says "allowed". The code
(`features/ipv6/body.ts`) refuses them, with a ceiling comment. They use the same key as the verified slaac/dhcpv6 change, so they are
low risk, but each needs its own write → read-back → restore.

### 5.4 Caveats (IPv6)

- Every `dial_type` change and every PD/address-type change re-applies the IPv6 WAN. With pppoev6 + Sync it may re-dial the shared PPPoE
  session (inferred; jobs 6-13 saw **no** IPv4 re-dial for the verified changes).
- `bridge` passes upstream IPv6 through. On a PPPoE-direct WAN there is no upstream IPv6 router, so bridge probably means **no IPv6 for
  clients** (inferred).
- `6to4` needs a public IPv4 (TP-Link FAQ 2642). Behind CGNAT it won't work. Warn.
- Changing the IPv6 WAN/LAN protocol **flushes the IPv6 firewall rules** (roquerodrigo `ipv6-firewall.md`). Snapshot `0x4230` and warn.

---

## 6. IPv6 firewall: add `0x4231`, remove `0x4232`, modify `0x4233`

App behaviour:
- add: `0x4231` with `{firewall_list:[rule]}`;
- remove: `0x4232` with `{firewall_list:[{id}]}`;
- **modify: `0x4233` with `{firewall_list:[rule]}`, the whole rule;**
- client list: `0x4234`.

Rule keys:
- `id`: string
- `ip`: string
- `name`: **base64**
- `port`: **integer**
- `protocol`: `all` | `tcp` | `udp`

The add and remove bodies match deco-local's X60-verified ones (`ipv6.md`).

**Modify body** :

```jsonc
{"firewall_list":[{"id":"<id from 0x4230>","ip":"<v6 or client>","name":"<b64>","port":<int>,"protocol":"all"|"tcp"|"udp"}]}
```

The app edits the rule object it loaded from the list (`id` kept) and sends it whole. The `operation` string is
not in the app. deco-local's `"add"`/`"remove"` worked on the X60 even though the route names are `write`/`remove`, so the string seems not
to matter; use `"edit"`, the word our M4 accepted for its other list edits (`0x40B2`, `0x40C2`, `0x4297`), and here too (job 136, 2026-12-24). Confidence: **m4-verified**.

Other facts:
- **Limit:** an add over `firewall_list_limit` (32 on our M4) answers `"rule num exceeds max num limit"` (roquerodrigo `ipv6-firewall.md`).
- **`port`** is Integer in the app. Ship single ports as int.
- Rules take effect after the IPv6 firewall service reloads (`ipv6-firewall.md`). The read-back is immediate, but the filter may lag.
- They are flushed on an IPv6 protocol change (§5.4).
- `0x4234` IPV6_CLIENT_LIST_GET pings neighbours to fill its table (`ipv6-firewall.md`), so it is not a pure read. Keep it on the slow loop.

---

## Differences between sources and models

1. **Live evidence:** none for any WAN write on any model. The app settles the shapes; only a live test settles the firmware's reaction.
2. **PPPoE credential encoding:** the app = **base64**, which agrees with PedroGrilo (`network.ts`). deco-local's "plain" (`WRITES.md`)
   **disagrees with the app**. It probably describes the plain-text *read*, which the app's tolerant decoder accepts.
   The M4 read is plain; the app's write is base64.
3. **When `user_info` is sent:** the app = only changed fields, omitted when unchanged, plus `auto_config:false`. This agrees with PedroGrilo.
   deco-local's "always both, refuse without a password" **disagrees with the app**.
4. **`service_info`:** the app adds it to PPPoE writes when the PPPOE_SERVICE component is present. **Neither upstream sends it.** Whether the
   M4 negotiates that component is unknown.
5. **IPv6 bridge:** the app sends **two requests with `lan:{}`** on the M4. PedroGrilo sends one request without `lan`
   (`network.ts`). The app wins. Check `features/ipv6/body.ts` if bridge is ever enabled.
6. **Static IPv6:** not in the app. Upstreams that list it describe other firmware or the web UI.
7. **MAC clone keys:** the app has `enable` + `clone_mode` + `mac` (hyphenated). deco-local's read-merge-write gives only the off body.
   pydeco's `{clone_mode}` lacks `enable`. roquerodrigo's `"default"` mode is a web-form value, not an app wire value.
8. **WAN port:** the app body is `{type}` or `{type, fixed_wan_port}`. pydeco's key list (`opcodes.py`) is the GET's keys, not a body.
9. **IPTV/VLAN:** on the M4 the app uses `VLAN_SET` with the IPTV fields (vlan ≥ v3). PedroGrilo's `vlanParams` is the < v3 "VLAN" screen.
   roquerodrigo's `iptv` form is the web API. `IPTV_SET` is a separate screen behind the `iptv` component, which the M4 app doesn't show.
10. **Envelope:** the app sends `{config_version, params}` with no `operation` (= PedroGrilo). deco-local's `operation:"set"` is accepted by
    the M4 (m4-verified on IPV6_SET), so the panel keeps it.
11. **Component list:** our COMP_NEGOTIATE fixture (empty request) shows `vlan` v1 and no `wan`/`iptv`/L2TP components. The app's behaviour
    on the M4 (IPTV/VLAN menu, PD/Assigned Type, L2TP/PPTP/DS-Lite) shows that the app's negotiation, with `{role, username}`, returns more.

## Safe test plan (each step a new go-ahead, typed word, someone at home, panel host on Ethernet, Deco app ready)

The snapshot reads for `IPV4_SET` are:
- `IPV4_GET` (the verify target);
- `INTERNET_GET` (dial/inet status, public IP; **password compared in memory only**);
- `IPV6_GET`, `IPV6_FIREWALL_LIST_GET`, `LAN_IP_GET` (`wan_ip`).

Verify only the keys sent. For auto-DNS types never compare `ip_info.dns*`/`ip`/`gateway`, because they are ISP-assigned. Run the
connectivity check and offer **Keep Changes / Revert** after every step except 1 (the script asks Keep/Revert after each; no answer reverts).

1. **Ping write-back** `{"wan":{"enable_ping":<current>}}` (`live:ipv4 --step ping-writeback`). Expect no WAN change. Compare INTERNET_GET
   `dial_status` and the public IP before and after (does the partial re-dial?).
2. **Ping flip, then restore** (`--step ping-flip`, then `--step ping-restore`).
3. **PPPoE same-type write-back without credentials** (`--step pppoe-writeback`):
   `{"wan":{"dial_type":"pppoe","support_mtu_size":true,"enable_auto_dns":true,"mtu_size":1480}}` (the app's own body, minus `service_info`).
   It runs before both DNS steps, because on a PPPoE line they send this same body (without `user_info`) with the DNS keys changed:
   the first send of that account-risk body must be the pure write-back. The script refuses the DNS steps on a PPPoE line until a
   done `pppoe-writeback` record exists.
   - After a settle, the gate checks four things: the username reads back equal; a hash of the INTERNET_GET `user_info` (held in memory
     only, never stored or logged) is unchanged; no IPV4_GET setting the body did not name changed (ISP-assigned `ip_info` aside); and
     `dial_status` is `connected`. The same guard runs for every IPV4_SET on a PPPoE line, ping included. The script also diffs
     IPV4_GET and the IPv6 settings (`enable_ipv6`, `wan.dial_type`, `wan.enable_share_ipv4`, `wan.get_addr_type`,
     `wan.enable_prefix_delegation`, `wan.enable_auto_dns`, `lan.assigned_type`) and stops on any change.
   - If any check fails, writes stop and the user re-enters the PPPoE username and password **by hand in the Deco app**. The panel accepts
     no typed password, so no rollback can send credentials; credential loss is recovered in the app.
   - Also check that INTERNET_GET `service_info` names are unchanged.
4. **Primary/Secondary DNS change and back** (`--step dns-manual --dns1 .. --dns2 ..`, then `--step dns-auto`):
   `enable_auto_dns:false, ip_info:{dns1,dns2}` (public resolvers; never 0.0.0.0, broadcast, multicast, loopback or an address in the LAN
   subnet, the Deco itself included; another private subnet is allowed), then `enable_auto_dns:true` without `ip_info`. On PPPoE both
   bodies are the PPPoE body without `user_info`, so they come after step 3, and they do touch the account's line (the Deco re-dials):
   the account hash is still checked. Answer **revert** to `dns-manual` to put Auto DNS back; run `dns-auto` only while Manual DNS is
   still live, and answer revert to it as well.
5. **Type / credentials:** never written by the panel. Use the Deco app.
6. **IPv6 extras** (one per run, each restored, always two requests):
   - PD off → on; manual DNS → auto; Assigned Type nd_proxy → slaac, rdnss → slaac; Get IPv6 Address stateless → auto.
   - Then, only if losing IPv6 for a while is acceptable: dynamic_ipv6 → pppoev6, and bridge (`lan:{}`) → pppoev6.
   - Before each type change, export the firewall list (it may be flushed) and re-add it afterwards.
7. **IPv6 firewall** (IPv6 on):
   - Add a throwaway rule (unused high port, name `deco-panel-test`, int port) and read.
   - **Modify** its port with the whole rule (same `id`) and read: is the `id` kept and the port changed?
   - Remove it by `id` and read.
8. **MAC Clone** (disruptive):
   - Off write-back `{"enable":false}` first: does it re-apply the WAN?
   - Then, only if the feature is wanted: `{"enable":true,"clone_mode":"custom","mac":"<the WAN's own current MAC from IPV4_GET ip_info.mac, hyphenated>"}`.
     That clones the MAC the ISP already sees, so the internet should stay up.
   - Restore `{"enable":false}`. Verify `enable` (and `clone_mode`/`mac` if the read returns them).
9. **WAN Port** (disruptive): `{"type":"fixed","fixed_wan_port":<linked_port>}` (pins the port the modem is on), read, then restore
   `{"type":"auto"}`. Never send a port other than `linked_port`.
10. **IPTV/VLAN** (disruptive): only the app's off body `{"vlan":{"enable":false,"iptv_enable":false,"support_tag_802_1q":false}}` as a
    write-back. The panel verifies `iptv_port` is unchanged. An on-test is only useful if the ISP needs a VLAN.

Recovery for every step: Deco app → Internet Connection → Internet Settings (IPv4/IPv6), or More → Advanced → the item. If the WAN stays down,
the app still works locally on the LAN.

## Sources

**Upstream commits** (clones in `research/upstream/`, git-ignored):
- averagenative/deco-local (MIT, (c) 2026 Dan Michael) `90e153a23889f7ae746d3365f1d98e4342523fb2`:
  - `docs/WRITES.md` (envelope, firewall, WAN bodies, "plain");
  - `deco_features.py`, `deco_api.py`, `deco_desktop/screens/internet.py`.
- PedroGrilo/tplink-deco-dashboard (MIT, (c) 2026 Pedro Grilo) `fe36e2b693e08f6f9579f122cda127725a6ab555`:
  - `server/deco/network.ts`, `api.ts`, `tmp.ts`, `b64.ts`;
  - `shared/types.ts`, `src/lib/locales/en.ts`.
- mthsg/pydeco-tmp (MIT) `1e187b68befbc0dfc8f30b19fa5e229cc91388f9`: `src/pydeco/opcodes.py`.
- ukbodypilot/deco-local (MIT) `81692b56e90a1be9f8b79084c5aed739f60d7fd2`: `deco_local/tmp.py`.
- t0mer/Atlantis (Apache-2.0) `470b0165113a17c93abaa04d29f8815143609728`: `internal/deco/tmpclient/parse.go` (IPV4_GET read only).
- roquerodrigo/tplink-deco-api (MIT) `6f6f3565596101a3651a2769e42d0a392aca1601`: `docs/endpoints/network.md`,
  `iptv.md`, `ipv6-firewall.md`, `device.md`.
- msageha/tplink-deco-be85-api (**GPL-3.0, facts only**) `b07a588c7d492874236fa598ff4c0afd7a57cb1c`: `src/deco/catalog.py` route names.
- AlexandrErohin/TP-Link-Archer-C6U (**GPL-3.0, facts only**) `4a4f4285c27dac13fe2249b4494d1365f6fe347e`: `test/test_client_deco.py`.
- TP-Link FAQ 2642 (https://www.tp-link.com/au/support/faq/2642): IPv6 types. Behaviour only.

**Project:**
- Fixtures: `0x4004_IPV4_GET.json`, `0x400c_INTERNET_GET.json`, `0x4226_MAC_CLONE_GET.json`, `0x4293_MAC_CLONE_CLIENT_LIST_GET.json`,
  `0x4242_FIXED_WAN_PORT_GET.json`, `0x4224_IPTV_GET.json`, `0x420d_VLAN_GET.json`, `0x4230_IPV6_FIREWALL_LIST_GET.json`, `0x4006_IPV6_GET.json`,
  `0x4001_COMP_NEGOTIATE.json`.
- Raw probe shapes (git-ignored; encodings only).
- `scripts/fixtures/redact.ts`, `src/server/deco/denylist.ts`, `docs/app-ui-notes.md`, `docs/protocol/ipv6.md`.

## Confidence (per write and shape)

| Setting | Opcode | Body template (`params`) | Source | Confidence | Live order |
|---|---|---|---|---|---|
| Ignore Ping from WAN | `0x4005` | `{wan:{enable_ping:bool}}` (partial; `true` = ignore) | app; deco-local agrees | app-derived (3.10.795) | 1, 2 |
| PPPoE, same type, MTU/auto DNS | `0x4005` | `{wan:{dial_type:"pppoe",support_mtu_size,enable_auto_dns,mtu_size}}`, no `user_info` (app adds `service_info` only with PPPOE_SERVICE) | app | app-derived (3.10.795) | 3 |
| PPPoE DNS manual / auto | `0x4005` | above + `enable_auto_dns:false, ip_info:{dns1,dns2}` | app | app-derived (3.10.795) | 4 |
| MTU Size | `0x4005` | `mtu_size:int` (576-1492 PPPoE, 576-1500 others) | app, deco-local limits | app-derived (3.10.795) | with 3/4 |
| PPPoE Username / Password | `0x4005` | `user_info:{username:b64?, password:b64?, auto_config:false}`, changed fields only | app | app-derived (3.10.795); **panel never sends** (by design) | — |
| Dynamic IP | `0x4005` | `{wan:{dial_type:"dynamic_ip",support_mtu_size,enable_auto_dns,mtu_size,ip_info?}}` | app | app-derived (3.10.795); type change refused by design | — |
| Static IP | `0x4005` | `{wan:{dial_type:"static_ip",support_mtu_size,ip_info:{ip,mask,gateway,dns1,dns2},mtu_size}}` | app | app-derived (3.10.795); type change refused by design | — |
| L2TP / PPTP | `0x4005` | `{wan:{dial_type,support_mtu_size,mtu_size,user_info:{username?,password?,vpn_server},secondary_connection,connection_info?}}` | app | app-derived (3.10.795); read-only by design | — |
| DS-Lite / V6 Plus / OCN | `0x4005` | `dial_type` + `aftr_type`/`aftr_name`/`dslite_type` or `carrier` | app | app-derived (3.10.795); read-only by design | — |
| IPv6 two-request order | `0x4007` | `{enable_ipv6:true,wan}` then `{enable_ipv6:true,wan,lan}`; off = one `{enable_ipv6:false}` | app | **m4-verified** (pppoev6); rule app-derived | applies to all of 6 |
| IPv6 Dynamic IP / 6to4 | `0x4007` | §5.3 | app | app-derived (3.10.795) | 6 (type changes last) |
| IPv6 Bridge | `0x4007` | `wan:{dial_type:"bridge"}`, `lan:{}`, two requests | app | app-derived (3.10.795); **differs from PedroGrilo** | 6 (last) |
| IPv6 Static IP | — | not in the app | app | n/a (doesn't exist) | — |
| IPv6 PPPoE Sync off + own credentials | `0x4007` | `enable_share_ipv4:false, user_info{username:b64?, password:b64?}` (no `auto_config`) | app | app-derived (3.10.795); **panel never sends credentials** | — |
| Get IPv6 Address | `0x4007` | `wan.get_addr_type` (`auto`/`stateful`/`stateless`/`non_address`) | app | app-derived (3.10.795) | 6 |
| Prefix Delegation off | `0x4007` | `wan.enable_prefix_delegation:false` | app | app-derived (3.10.795) | 6 (first) |
| IPv6 manual DNS | `0x4007` | `enable_auto_dns:false, ip_info:{dns1,dns2}` | app | app-derived (3.10.795) | 6 |
| Assigned Type nd_proxy / rdnss | `0x4007` | `lan.assigned_type` | app; key m4-verified | app-derived (values), m4-verified (key) | 6 |
| IPv6 firewall add | `0x4231` | `{firewall_list:[{ip,port:int,protocol,name:b64}]}`, `"add"` | deco-local; app | upstream-verified (X60) | 7 |
| IPv6 firewall remove | `0x4232` | `{firewall_list:[{id}]}`, `"remove"` | deco-local; app | upstream-verified, IPv6 on only | 7 |
| IPv6 firewall modify | `0x4233` | `{firewall_list:[{id,ip,name:b64,port:int,protocol}]}`, `"edit"` | app | **m4-verified** (job 136) | 7 |
| MAC Clone off | `0x4227` | `{enable:false}` | app | app-derived (3.10.795) | 8 |
| MAC Clone on | `0x4227` | `{enable:true,clone_mode:"custom"\|"connected_device",mac:"AA-BB-…"}` | app | app-derived (3.10.795) | 8 (own MAC only) |
| WAN Port auto | `0x4243` | `{type:"auto"}` | app | app-derived (3.10.795) | 9 (restore) |
| WAN Port fixed | `0x4243` | `{type:"fixed",fixed_wan_port:int}` (= `linked_port`) | app | app-derived (3.10.795) | 9 |
| IPTV/VLAN off | `0x420E` | `{vlan:{enable:false,iptv_enable:false,support_tag_802_1q:false}}` (read clone, `iptv_port` dropped) | app | app-derived (3.10.795) | 10 |
| IPTV/VLAN on (Internet VLAN / IPTV) | `0x420E` | read clone + `enable, isp_name:b64, id:int, priority:int, iptv_mode, iptv_enable, iptv_isp_name:b64, iptv_id:int, iptv_priority:int, iptv_port?` | app | app-derived (3.10.795) | only if the ISP needs it |
| IPTV (separate screen) | `0x4225` | `{enable,type,mode:b64,vlan_id:int,vlan_priority:int}` | app | app-derived (3.10.795); **not the M4 path** | never (M4 shows IPTV/VLAN) |
| (not used) | `0x420C` WAN_SET, `0x407C`, `0x404F` | — | — | not used | — |
